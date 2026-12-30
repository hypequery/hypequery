import { semanticResponseMeta } from './utils/semantic-response-meta.js';
/**
 * Converts a DatasetInstance into a standard ServeEndpoint for semantic queries.
 *
 * The generated endpoint is a POST handler that:
 * - Accepts dimensions, measures, filters, orderBy, limit, offset, by
 * - Validates requested dimensions/measures/filters against the dataset contract
 * - Executes via the shared DatasetClient (result cache included)
 * - Applies Serve-managed tenant filtering when configured
 * - Returns { data } or { data, meta } based on headers
 */

import { z } from 'zod';
import type {
  AuthContext,
  EndpointHandler,
  EndpointMetadata,
  ServeEndpoint,
  ServeMiddleware,
} from '../../types.js';
import type {
  DatasetClient,
  QueryBuilderFactoryLike,
} from '@hypequery/datasets';
import { buildDatasetInputSchema } from '@hypequery/datasets/schemas';
import type { DatasetQuery } from '@hypequery/datasets/internal';
import { datasetForStream } from '@hypequery/datasets/internal';
import { ServeHttpError } from '../../errors.js';
import {
  resolveSemanticExecutionRuntime,
  resolveSemanticQueryBuilder,
} from '../query-builder-context.js';
import { buildDatasetQueryDescription } from './utils/dataset-query-metadata.js';
import { resolveDatasetEntry, resolveStreamMaxRows, type DatasetEntry } from './utils/dataset-entry.js';
import {
  ARROW_STREAM_MEDIA_TYPE,
  NDJSON_MEDIA_TYPE,
  requestedStreamFormat,
} from './utils/stream-format.js';
import { datasetNdjsonStream } from './utils/ndjson-frames.js';
import { streamBody } from '../../utils/stream-body.js';
import { queryCostReporter } from './utils/query-cost-reporter.js';
import { resolveLocalAuthRequirement } from '../../auth-requirement.js';
import { endpointMaxLimit } from './utils/client-endpoint-profile.js';
import { assertRelatedDatasetAccess, type RelatedDatasetPolicies } from './utils/related-dataset-policy.js';
import { runDatabaseQuery } from '../../utils/database-connection-errors.js';

export type { DatasetEntry } from './utils/dataset-entry.js';

// ---------------------------------------------------------------------------
// Zod schemas for dataset query input / output
// ---------------------------------------------------------------------------

const datasetResultMetaSchema = z.object({
  timingMs: z.number().optional(),
  sql: z.string().optional(),
  tenant: z.string().optional(),
  rowCount: z.number().optional(),
  pagination: z.object({
    limit: z.number(),
    offset: z.number(),
    hasMore: z.boolean(),
  }).optional(),
  cache: z.object({
    hit: z.boolean(),
    ageMs: z.number().optional(),
    stale: z.boolean().optional(),
  }).optional(),
  // Sent only with `trustedDiagnostics`.
  cost: z.object({
    dataset: z.string(),
    tenant: z.string().optional(),
    cached: z.boolean(),
    statements: z.number().optional(),
    readRows: z.number().optional(),
    readBytes: z.number().optional(),
    elapsedMs: z.number().optional(),
    queryIds: z.array(z.string()).optional(),
  }).optional(),
}).optional();

const datasetResultSchema = z.object({
  data: z.array(z.record(z.string(), z.unknown())),
  meta: datasetResultMetaSchema,
});

// ---------------------------------------------------------------------------
// Factory
// ---------------------------------------------------------------------------

export function createDatasetEndpoint<TAuth extends AuthContext>(
  name: string,
  entry: DatasetEntry<TAuth>,
  analytics: DatasetClient,
  builderFactory: QueryBuilderFactoryLike,
  relatedPolicies?: RelatedDatasetPolicies,
): ServeEndpoint<z.ZodTypeAny, typeof datasetResultSchema, any, TAuth, any> {
  const resolved = resolveDatasetEntry(entry);
  const ds = resolved.dataset;
  const effectiveMaxLimit = endpointMaxLimit(ds, resolved.maxLimit);
  const streamMaxRows = resolveStreamMaxRows(name, ds, resolved.stream, effectiveMaxLimit);
  // Build a schema whose dimension/measure/filter fields are enumerated from
  // this dataset's contract, so OpenAPI/docs and clients see the valid fields.
  const datasetQueryInputSchema = buildDatasetInputSchema(ds, {
    includeMeta: true,
    // Serve executes through the dataset client, which applies conditions.
    having: true,
    // ...and passes the selected time axis through to it.
    timeKey: true,
    requireSelection: false,
    enforceResultLimit: false,
    maxOffset: undefined,
    maxDimensions: undefined,
    maxMeasures: undefined,
    maxFilters: undefined,
    maxOrderBy: undefined,
  });

  const metadata: EndpointMetadata = {
    path: '', // filled by router.register
    method: 'POST',
    name: name,
    summary: `Query the "${name}" semantic dataset`,
    description: buildDatasetQueryDescription(ds, effectiveMaxLimit),
    tags: ['datasets'],
    requiresAuth: resolveLocalAuthRequirement(resolved),
    requiredRoles: resolved.requiredRoles,
    requiredScopes: resolved.requiredScopes,
    cacheTtlMs: resolved.cache,
    visibility: 'public',
    custom: {
      usesServeTenantRuntime: true,
    },
  };

  const handler: EndpointHandler<any, any, any, TAuth> = async (ctx) => {
    const semanticContext: Record<string, unknown> = ctx;
    const input = ctx.input ?? {};
    const start = Date.now();
    const runtime = resolveSemanticExecutionRuntime(semanticContext);
    // A stream is asked for with Accept; an endpoint that does not stream answers with a page.
    const streamFormat = streamMaxRows === undefined
      ? undefined
      : requestedStreamFormat(ctx.request?.headers?.accept);
    const rowCap = streamFormat ? streamMaxRows! : effectiveMaxLimit;

    // Validate
    const query: DatasetQuery = {
      dimensions: input.dimensions,
      measures: input.measures,
      filters: input.filters,
      having: input.having,
      segments: input.segments,
      orderBy: input.orderBy,
      limit: Math.min(input.limit ?? rowCap, rowCap),
      offset: input.offset,
      by: input.by,
      timeKey: input.timeKey,
      timezone: input.timezone,
    };
    assertRelatedDatasetAccess(ds, query, ctx.auth ?? null, relatedPolicies);
    const validationContext = runtime ? { runtime } : undefined;
    // A stream is validated against the dataset's stream ceiling (maxStreamRows).
    const validation = analytics.validate(
      streamFormat ? datasetForStream(ds) : ds,
      query,
      validationContext,
    );
    if (!validation.valid) {
      throw new ServeHttpError(
        400,
        'VALIDATION_ERROR',
        validation.errors.join('; ')
      );
    }

    // Execute through the shared client so per-entry cache TTLs apply.
    const runtimeBuilderFactory = resolveSemanticQueryBuilder(
      semanticContext,
      builderFactory,
    );
    if (ctx.tenantId) {
      if (!runtime?.tenant || !ds.tenantKey) {
        throw new ServeHttpError(
          500,
          'INTERNAL_SERVER_ERROR',
          `Dataset endpoint "${name}" requires dataset tenantKey and serve tenant runtime when tenant isolation is enabled.`,
        );
      }
    }
    const executionRuntime = {
      ...runtime,
      builderFactory: runtimeBuilderFactory,
      tenant: runtime?.tenant,
    };
    // Meta — opt in via the `includeMeta` input field or the x-include-meta header.
    const includeMeta = input.includeMeta === true
      || ctx.request?.headers?.['x-include-meta'] === 'true';

    if (streamFormat === 'arrow') {
      const { data } = await runDatabaseQuery(
        () => analytics.streamArrow(ds, query, { runtime: executionRuntime }),
      );
      return streamBody(data, ARROW_STREAM_MEDIA_TYPE);
    }
    if (streamFormat === 'ndjson') {
      const { data, meta } = await runDatabaseQuery(
        () => analytics.stream(ds, query, { runtime: executionRuntime }),
      );
      const startMeta = includeMeta
        ? semanticResponseMeta({ ...meta, timingMs: Date.now() - start }, resolved.trustedDiagnostics)
        : undefined;
      const frames = datasetNdjsonStream(data, startMeta);
      return streamBody(frames.stream, NDJSON_MEDIA_TYPE, { failure: frames.failure });
    }

    const result = await runDatabaseQuery(() => analytics.execute(ds, query, {
      runtime: executionRuntime,
      cache: typeof resolved.cache === 'number' && resolved.cache > 0
        ? { ttlMs: resolved.cache }
        : undefined,
      // Measured only for the author: their hook, or an endpoint they marked trusted.
      queryCost: queryCostReporter(ctx) ?? (includeMeta && resolved.trustedDiagnostics === true),
    }));
    const timingMs = Date.now() - start;

    return {
      data: result.data,
      meta: includeMeta
        ? semanticResponseMeta({ ...result.meta, timingMs }, resolved.trustedDiagnostics)
        : undefined,
    };
  };

  return {
    key: name,
    method: 'POST',
    inputSchema: datasetQueryInputSchema,
    outputSchema: datasetResultSchema,
    handler,
    query: undefined,
    middlewares: (resolved.middlewares ?? []) as ServeMiddleware<any, any, any, TAuth>[],
    auth: resolved.auth ?? null,
    tenant: resolved.tenant,
    metadata,
    cacheTtlMs: resolved.cache ?? null,
    // The same request answers with a JSON page or a stream depending on
    // Accept, so a cache must key on it.
    defaultHeaders: streamMaxRows === undefined ? undefined : { vary: 'Accept' },
    requiredRoles: resolved.requiredRoles,
    requiredScopes: resolved.requiredScopes,
  };
}

import { createHash } from 'node:crypto';
import type { DatasetCatalogSource } from '@hypequery/datasets';
import {
  buildCanonicalSemanticQuerySchemas,
  toSemanticJsonSchema,
  type CanonicalSemanticQuerySchemas,
} from '@hypequery/datasets/schemas';
import { z, type ZodTypeAny } from 'zod';
import type { DatasetRegistry, MCPQueryFeatures, MCPQueryLimits } from '../../types.js';
import { queryDatasetArgsSchema } from '../args.js';
import { resolveQueryLimits } from './query-limits.js';
import { advertiseDatasetQueryLimits } from './query-schema.js';
import { hoistDefinitions } from './json-schema-definitions.js';
import { semanticQueryFeatureOptions } from './query-features.js';

/**
 * Compile exact schemas for real Dataset registries. The shipped loose registry
 * type also accepts legacy metadata-only objects; retain a generic validator for
 * those compatibility inputs until the publishing API replaces them.
 */
export function buildMCPQuerySchemas(
  datasets: DatasetRegistry,
  configured?: MCPQueryLimits,
  /**
   * Datasets offered as a `query_dataset` target. Defaults to all of them.
   *
   * A dataset outside this list can still be joined to; it is only withheld as
   * a direct target, which a hosted gateway needs when a caller may not query it.
   */
  queryableDatasets?: readonly string[],
  /**
   * The analysis features to advertise and accept; each defaults to on. CORE-03
   * requires the hosted gateway to list exactly what the local executor runs,
   * so a host turns a feature off only when its executor cannot run it.
   */
  features: MCPQueryFeatures = {},
): CanonicalSemanticQuerySchemas {
  const featureOptions = semanticQueryFeatureOptions(features);
  const limits = resolveQueryLimits(undefined, configured);
  const queryable = queryableDatasets === undefined ? undefined : new Set(queryableDatasets);
  const entries = Object.entries(datasets).sort(([left], [right]) => (
    left < right ? -1 : left > right ? 1 : 0
  ));

  if (entries.length === 0) {
    const queryDatasetJsonSchema = toSemanticJsonSchema(queryDatasetArgsSchema);
    const manifestHash = createHash('sha256').update(JSON.stringify({
      query_dataset: queryDatasetJsonSchema,
    })).digest('hex');
    return Object.freeze({
      queryDataset: queryDatasetArgsSchema,
      queryDatasetJsonSchema,
      manifestHash,
    });
  }

  if (entries.every(([, dataset]) => isCanonicalSchemaSource(dataset))) {
    return buildCanonicalSemanticQuerySchemas(
      datasets as Record<string, DatasetCatalogSource>,
      {
        grainField: 'grain',
        ...limits,
        ...(queryableDatasets === undefined ? {} : { queryableDatasets }),
        ...featureOptions,
      },
    );
  }

  const datasetSchemas: ZodTypeAny[] = [];
  const datasetJsonSchemas: CanonicalSemanticQuerySchemas['queryDatasetJsonSchema'][] = [];

  for (const [name, dataset] of entries) {
    if (isCanonicalSchemaSource(dataset)) {
      const exact = buildCanonicalSemanticQuerySchemas(
        { [name]: dataset },
        { grainField: 'grain', ...limits, ...featureOptions },
      );
      if (queryable === undefined || queryable.has(name)) {
        datasetSchemas.push(exact.queryDataset);
        datasetJsonSchemas.push(exact.queryDatasetJsonSchema);
      }
    } else {
      // Keep compatibility local to the legacy entry. A registry-wide fallback
      // would erase exact contracts for every valid Dataset beside it.
      const queryDataset = queryDatasetArgsSchema.extend({ dataset: z.literal(name) });
      if (queryable === undefined || queryable.has(name)) {
        datasetSchemas.push(queryDataset);
        datasetJsonSchemas.push(advertiseDatasetQueryLimits(
          toSemanticJsonSchema(queryDataset),
          { [name]: dataset },
          configured,
        ));
      }
    }
  }

  const queryDataset = unionSchemas(datasetSchemas, z.object({ dataset: z.never() }).strict());
  // Each exact schema was compiled alone, so their definitions are renamed
  // apart before they share one document.
  const queryDatasetJsonSchema = unionJsonSchemas(
    datasetJsonSchemas.map((schema, index) => hoistDefinitions(schema, `d${index}_`)),
    toSemanticJsonSchema(queryDataset),
  );
  const manifestHash = createHash('sha256').update(JSON.stringify({
    query_dataset: queryDatasetJsonSchema,
  })).digest('hex');

  return Object.freeze({
    queryDataset,
    queryDatasetJsonSchema,
    manifestHash,
  });
}

function isCanonicalSchemaSource(dataset: unknown): dataset is DatasetCatalogSource {
  if (!dataset || typeof dataset !== 'object') return false;
  const source = dataset as Record<string, unknown>;
  return source.__type === 'dataset'
    || ('requiresTenant' in source && 'supportedGrains' in source && 'orderableFields' in source);
}

function unionSchemas(schemas: ZodTypeAny[], empty: ZodTypeAny): ZodTypeAny {
  // No variants means nothing is offered under this tool. `z.union([])` throws,
  // and a permissive fallback would advertise every dataset instead of none.
  if (schemas.length === 0) return empty;
  return schemas.length === 1
    ? schemas[0]
    : z.union(schemas as [ZodTypeAny, ZodTypeAny, ...ZodTypeAny[]]);
}

function unionJsonSchemas(
  hoisted: ReturnType<typeof hoistDefinitions>[],
  empty: CanonicalSemanticQuerySchemas['queryDatasetJsonSchema'],
): CanonicalSemanticQuerySchemas['queryDatasetJsonSchema'] {
  if (hoisted.length === 0) return empty;
  const definitions = Object.assign({}, ...hoisted.map(item => item.definitions));
  const schemas = hoisted.map(item => item.schema);
  const union = schemas.length === 1 ? schemas[0] : { type: 'object', anyOf: schemas };
  return Object.keys(definitions).length === 0 ? union : { ...union, definitions };
}

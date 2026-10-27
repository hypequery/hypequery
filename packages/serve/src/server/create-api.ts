import { createDiscoveryEndpoint } from "../semantic/datasets/discovery-endpoint.js";
import { buildDiscoveryCatalogSource } from "../semantic/datasets/utils/discovery-catalog-source.js";
import { collectRelatedDatasetPolicies } from "../semantic/datasets/utils/related-dataset-policy.js";
import type {
  AuthContext,
  AuthStrategy,
  HypeQueryAPI,
  ServeContextFactory,
  ServeEndpointMap,
  ServeHandler,
  ServeLifecycleHooks,
  ServeMiddleware,
  ServeQueriesMap,
  ServeConfig,
  MetricsConfig,
  DatasetsConfig,
  ServeSemanticEndpointMap,
} from "../types.js";
import { createEndpoint } from "../endpoint.js";
import { ServeRouter, applyBasePath, normalizeRoutePath } from "../router.js";
import { ensureArray } from "../utils.js";
import { ServeQueryLogger, formatQueryEvent, formatQueryEventJSON } from "../query-logger.js";
import { createServeHandler } from "../pipeline.js";
import { createDocsEndpoint, createOpenApiEndpoint } from "../pipeline.js";
import { resolveCorsConfig } from "../cors.js";
import { createExecuteQuery } from "./execute-query.js";
import { createAPImethods } from "./api-builder.js";
import { createCacheObservability, detectBuilderCache } from "../cache-observability.js";
import { assertDatasetsSupported, createDatasetClient, serializeSemanticContract, toQueryBuilderFactory } from "@hypequery/datasets";
import { resolveDatasetEntry } from "../semantic/datasets/utils/dataset-entry.js";
import {
  createMetricEndpoint,
  createDatasetEndpoint,
  createSemanticContractEndpoint,
  buildSemanticContractSource,
} from "../semantic/datasets/index.js";
import { attachServeMcpSource } from "./mcp-source.js";
import { collectMcpRestrictions } from "../semantic/datasets/utils/mcp-restrictions.js";
import { exportClientContract, resolveClientMountPath } from "./client-contract.js";
import { createClientEndpointBinding, type ClientEndpointBinding } from "../semantic/datasets/utils/client-endpoint-binding.js";
import { endpointClientProfile } from "../semantic/datasets/utils/client-endpoint-profile.js";
import { resolveDatasetEntry } from "../semantic/datasets/utils/dataset-entry.js";
import { resolveMetricEntry } from "../semantic/datasets/metric-endpoint.js";
import { effectiveEntryTenant, semanticTenantConfigWarnings, type ServedTenantDataset } from "../semantic/datasets/utils/tenant-column-warnings.js";
import { attachSemanticQueryBuilder, extractQueryBuilderFromContext } from "../semantic/query-builder-context.js";
import { createContextQueryBuilder, type ContextQueryBuilder } from "./context-query-builder.js";

const assertSemanticKeyAvailable = (
  queryEntries: Record<string, unknown>,
  key: string,
  kind: "metric" | "dataset",
) => {
  if (key in queryEntries) {
    throw new Error(
      `createAPI: ${kind} "${key}" collides with an existing query key. ` +
      `Rename the ${kind} or the query to keep api.queries and api.execute() unambiguous.`,
    );
  }
};

/**
 * Create a transport-agnostic API definition.
 *
 * `createAPI` sets up queries, auth, tenancy, caching, and middleware —
 * without binding to any HTTP server or runtime. Use standalone transport
 * functions to serve the API:
 *
 * @example
 * ```ts
 * import { createAPI } from '@hypequery/serve';
 * import { startServer, toFetchHandler, toNodeHandler } from '@hypequery/serve';
 *
 * const api = createAPI({
 *   auth: jwtStrategy,
 *   queries: {
 *     revenue: { query: async () => db.table('orders').sum('amount').execute() },
 *   },
 * });
 *
 * // Standalone server
 * startServer(api, { port: 3000 });
 *
 * // Express / Node.js middleware
 * app.use('/analytics', toNodeHandler(api));
 *
 * // Serverless (Vercel, Cloudflare, etc.)
 * export default toFetchHandler(api);
 * ```
 */
export const createAPI = <
  TContext extends Record<string, unknown> = Record<string, unknown>,
  TAuth extends AuthContext = AuthContext,
  TQueries extends ServeQueriesMap<TContext, TAuth> = Record<never, never>,
  TMetrics extends MetricsConfig<TAuth> = Record<never, never>,
  TDatasets extends DatasetsConfig<TAuth> = Record<never, never>
>(
  config: ServeConfig<TContext, TAuth, TQueries, TMetrics, TDatasets>
): HypeQueryAPI<
  ServeEndpointMap<TQueries, TContext, TAuth>
    & ServeSemanticEndpointMap<TMetrics, TDatasets, TContext, TAuth>,
  TContext,
  TAuth
> => {
  const basePath = config.basePath ?? "/api/analytics";
  const router = new ServeRouter(basePath);
  const clientMountPath = resolveClientMountPath(config.clientContract?.mountPath);
  // Dataset and metric endpoints in registration order; each is exported at the
  // path the manifest names, so it resolves through `api` once that exists.
  const clientBindings: ClientEndpointBinding[] = [];
  // Client contract routes are POST. An `api.route()` override with another
  // method can't be advertised, but the endpoint's own POST route stays live.
  const clientPath = (key: string, routePath: string) => {
    const entry = api.manifest()[key];
    return entry?.method === 'POST' && entry.path ? entry.path : applyBasePath(basePath, routePath);
  };
  const globalMiddlewares: ServeMiddleware<any, any, TContext, TAuth>[] = [
    ...((config.middlewares ?? []) as ServeMiddleware<any, any, TContext, TAuth>[]),
  ];
  const authStrategies = ensureArray<AuthStrategy<TAuth>>(config.auth);
  const globalTenantConfig = config.tenant;
  const baseContextFactory = config.context as ServeContextFactory<TContext, TAuth> | undefined;

  // Extract queryBuilder from context.db if not provided in config.
  // Schema-typed builders are accepted and adapted to the call contract.
  const explicitQueryBuilder = config.queryBuilder
    ? toQueryBuilderFactory(config.queryBuilder)
    : undefined;
  let resolvedQueryBuilder = explicitQueryBuilder;
  let extractedFromContext = false;

  // With a context function the builder only exists per request; semantic
  // endpoints wire up against a stand-in bound to the first request's `ctx.db`.
  let contextQueryBuilder: ContextQueryBuilder | undefined;

  if (!resolvedQueryBuilder && baseContextFactory && (config.metrics || config.datasets)) {
    // If context is a static object (not a function), we can extract queryBuilder synchronously
    if (typeof baseContextFactory !== "function") {
      resolvedQueryBuilder = extractQueryBuilderFromContext(baseContextFactory as Record<string, unknown>);
      if (resolvedQueryBuilder) {
        extractedFromContext = true;
      }
    } else {
      contextQueryBuilder = createContextQueryBuilder();
      resolvedQueryBuilder = contextQueryBuilder.builder;
    }
  }

  const contextFactory: ServeContextFactory<TContext, TAuth> | undefined = baseContextFactory || resolvedQueryBuilder
    ? async ({ request, auth }) => {
        const baseContext = baseContextFactory
          ? typeof baseContextFactory === "function"
            ? await baseContextFactory({ request, auth })
            : baseContextFactory
          : ({} as TContext);

        // If queryBuilder was explicitly passed in config (not extracted from context),
        // attach it to context for backward compatibility
        if (explicitQueryBuilder) {
          return attachSemanticQueryBuilder(
            { ...(baseContext as TContext) },
            explicitQueryBuilder,
          ) as TContext;
        }

        // If context.db is a queryBuilder but we haven't extracted it yet,
        // also check and attach it to the semantic runtime for consistency
        if (!extractedFromContext && typeof baseContextFactory === "function") {
          const maybeQueryBuilder = extractQueryBuilderFromContext(baseContext as Record<string, unknown>);
          if (maybeQueryBuilder) {
            return attachSemanticQueryBuilder(
              { ...(baseContext as TContext) },
              contextQueryBuilder ? contextQueryBuilder.resolve(maybeQueryBuilder) : maybeQueryBuilder,
            ) as TContext;
          }
          if (contextQueryBuilder) {
            return attachSemanticQueryBuilder(
              { ...(baseContext as TContext) },
              contextQueryBuilder.missing,
            ) as TContext;
          }
        }

        return baseContext as TContext;
      }
    : undefined;
  const hooks = (config.hooks ?? {}) as ServeLifecycleHooks<TAuth>;
  const queryLogger = new ServeQueryLogger();

  // Wire up production query logging if configured
  if (config.queryLogging) {
    if (typeof config.queryLogging === 'function') {
      queryLogger.on(config.queryLogging);
    } else if (config.queryLogging === 'json') {
      queryLogger.on((event) => {
        const line = formatQueryEventJSON(event);
        if (line) console.log(line);
      });
    } else {
      queryLogger.on((event) => {
        const line = formatQueryEvent(event);
        if (line) console.log(line);
      });
    }
  }

  // Slow query warning
  if (config.slowQueryThreshold != null) {
    queryLogger.on((event) => {
      if (event.status === 'completed' && event.durationMs && event.durationMs > config.slowQueryThreshold!) {
        console.warn(`[hypequery/slow-query] ${event.method} ${event.path} took ${event.durationMs}ms (threshold: ${config.slowQueryThreshold}ms)`);
      }
    });
  }

  const openapiConfig = {
    enabled: config.openapi?.enabled ?? true,
    path: config.openapi?.path ?? "/openapi.json",
  };
  const docsConfig = {
    enabled: config.docs?.enabled ?? true,
    path: config.docs?.path ?? "/docs",
  };
  const openapiPublicPath = applyBasePath(basePath, openapiConfig.path);

  const configuredQueries = config.queries ?? ({} as TQueries);
  const queryEntries = {} as ServeEndpointMap<TQueries, TContext, TAuth>;
  for (const key of Object.keys(configuredQueries) as Array<keyof TQueries>) {
    const endpoint = createEndpoint<TContext, TAuth, TQueries[typeof key]>(
      String(key),
      configuredQueries[key],
    );
    const routePath = normalizeRoutePath(`/queries/${String(key)}`);

    const registeredEndpoint = {
      ...endpoint,
      metadata: { ...endpoint.metadata, path: routePath },
    };

    queryEntries[key as keyof TQueries] = registeredEndpoint as any;
    router.register(registeredEndpoint);
  }

  // Shared dataset client for all semantic endpoints, so metric and dataset
  // entries share one result cache.
  let sharedAnalytics: ReturnType<typeof createDatasetClient> | undefined;
  const getAnalytics = (builderFactory: NonNullable<typeof resolvedQueryBuilder>) => {
    sharedAnalytics ??= createDatasetClient({ queryBuilder: builderFactory });
    return sharedAnalytics;
  };

  // Process metrics — auto-generate POST endpoints
  // Related fields must satisfy the policy of the related dataset's own entry.
  const relatedPolicies = config.datasets
    ? collectRelatedDatasetPolicies(config.datasets, authStrategies.length > 0)
    : undefined;

  if (config.metrics) {
    const metricsEntries = config.metrics;
    const builderFactory = resolvedQueryBuilder;

    if (!builderFactory) {
      throw new Error(
        'createAPI: `queryBuilder` is required when `metrics` is provided. ' +
        'Pass the createQueryBuilder(config) return value as `queryBuilder`, ' +
        'or provide it via context as `context: () => ({ db: queryBuilder })`.',
      );
    }

    const analytics = getAnalytics(builderFactory);

    for (const [name, entry] of Object.entries(metricsEntries)) {
      assertSemanticKeyAvailable(queryEntries as Record<string, unknown>, name, "metric");
      const metricEndpoint = createMetricEndpoint(name, entry, analytics, builderFactory, relatedPolicies);
      const metricsPath = config.semanticPaths?.metrics ?? '/metrics';
      const routePath = normalizeRoutePath(`${metricsPath}/${name}`);
      const { metric, maxLimit } = resolveMetricEntry(entry);
      const clientEndpoint = createClientEndpointBinding(clientMountPath, () => {
        // A fixed grain always returns a period, which the contract cannot say.
        if (metric.__type === 'grained_metric_ref') return undefined;
        // Rows carry the value under the metric's name and React keys the hook
        // by the entry's key; as in Python's create_api, the two are one name.
        if (metric.name !== name) {
          throw new Error(
            `Client export: metrics entry "${name}" serves metric "${metric.name}". `
            + `Register it under its own name to export a client contract.`,
          );
        }
        return {
          dataset: metric.dataset,
          metric,
          name,
          path: clientPath(name, routePath),
          profile: endpointClientProfile(metric.dataset, maxLimit),
        };
      });
      clientBindings.push(clientEndpoint);

      const registeredEndpoint = {
        ...metricEndpoint,
        metadata: { ...metricEndpoint.metadata, path: routePath },
        clientEndpoint,
      };

      (queryEntries as Record<string, any>)[name] = registeredEndpoint;
      router.register(registeredEndpoint);
    }
  }

  // Process datasets — auto-generate POST endpoints for semantic dataset queries
  if (config.datasets) {
    const datasetEntries = config.datasets;
    const builderFactory = resolvedQueryBuilder;

    if (!builderFactory) {
      throw new Error(
        'createAPI: `queryBuilder` is required when `datasets` is provided. ' +
        'Pass the createQueryBuilder(config) return value as `queryBuilder`, ' +
        'or provide it via context as `context: () => ({ db: queryBuilder })`.',
      );
    }

    // Fail at setup, not on the first query, when the engine cannot run a dataset.
    assertDatasetsSupported(
      Object.values(datasetEntries).map(entry => resolveDatasetEntry(entry).dataset),
      builderFactory,
    );

    for (const [name, entry] of Object.entries(datasetEntries)) {
      assertSemanticKeyAvailable(queryEntries as Record<string, unknown>, `dataset:${name}`, "dataset");
      const datasetEndpoint = createDatasetEndpoint(
        name,
        entry,
        getAnalytics(builderFactory),
        builderFactory,
        relatedPolicies,
      );
      const datasetsPath = config.semanticPaths?.datasets ?? '/datasets';
      const routePath = normalizeRoutePath(`${datasetsPath}/${name}/query`);
      const { dataset: served, maxLimit } = resolveDatasetEntry(entry);
      const clientEndpoint = createClientEndpointBinding(clientMountPath, () => {
        // React keys a dataset hook `dataset:<id>`, and a dataset endpoint's
        // contract ID is its dataset's name, so the two must agree.
        if (served.name !== name) {
          throw new Error(
            `Client export: datasets entry "${name}" serves dataset "${served.name}". `
            + `Register it under its own name to export a client contract.`,
          );
        }
        return {
          dataset: served,
          path: clientPath(`dataset:${name}`, routePath),
          profile: endpointClientProfile(served, maxLimit),
        };
      });
      clientBindings.push(clientEndpoint);

      const registeredEndpoint = {
        ...datasetEndpoint,
        metadata: { ...datasetEndpoint.metadata, path: routePath },
        clientEndpoint,
      };

      (queryEntries as Record<string, any>)[`dataset:${name}`] = registeredEndpoint;
      router.register(registeredEndpoint);
    }
  }

  // Tenant config that semantic endpoints cannot honour is easy to miss: warn
  // once, using each entry's merged settings as its requests will.
  if (config.metrics || config.datasets) {
    const served: ServedTenantDataset[] = [
      ...Object.entries(config.metrics ?? {}).map(([entry, value]) => {
        const { metric, tenant } = resolveMetricEntry(value);
        const dataset = metric.__type === 'metric_ref' ? metric.dataset : metric.metric.dataset;
        return { entry, kind: 'metric' as const, dataset, tenant: effectiveEntryTenant(globalTenantConfig, tenant) };
      }),
      ...Object.entries(config.datasets ?? {}).map(([entry, value]) => {
        const { dataset, tenant } = resolveDatasetEntry(value);
        return { entry, kind: 'dataset' as const, dataset, tenant: effectiveEntryTenant(globalTenantConfig, tenant) };
      }),
    ];
    for (const warning of semanticTenantConfigWarnings(served)) {
      console.warn(warning);
    }
  }

  // Process semantic contract — expose a stable, hashed JSON contract for the
  // registered datasets (with named metrics grouped onto their datasets).
  if (config.datasets) {
    const contractSource = buildSemanticContractSource(config.datasets, config.metrics);
    const routePath = normalizeRoutePath(config.semanticPaths?.contract ?? '/contract');
    const contractEndpoint = createSemanticContractEndpoint(
      routePath,
      // Redact raw SQL on this public, unauthenticated surface; the contract is
      // still served for snapshots/docs/codegen without exposing internal SQL.
      () => serializeSemanticContract(contractSource, { includeSql: false }),
    );
    router.register(contractEndpoint);
    const discoverySource = buildDiscoveryCatalogSource(contractSource, config.datasets);
    router.register(createDiscoveryEndpoint(
      normalizeRoutePath(config.semanticPaths?.discovery ?? "/discovery"),
      // Project the catalog directly: contract serialization omits queryable
      // relationship measures that discovery callers need to select.
      () => discoverySource,
      config.discovery,
    ));
  }

  const corsConfig = resolveCorsConfig(config.cors);

  const handler: ServeHandler = createServeHandler<TContext, TAuth>({
    router,
    globalMiddlewares,
    authStrategies,
    tenantConfig: globalTenantConfig,
    contextFactory,
    hooks,
    queryLogger,
    verboseAuthErrors: config.security?.verboseAuthErrors ?? false,
    corsConfig,
  });

  const executeQuery = createExecuteQuery<TContext, TAuth>(
    queryEntries,
    authStrategies,
    contextFactory,
    globalMiddlewares,
    globalTenantConfig,
    hooks,
    queryLogger,
    config.security?.verboseAuthErrors ?? false,
  );

  // Lazy sources: the shared dataset client only exists once a semantic
  // endpoint is registered, and the builder cache only when the configured
  // query builder carries a `cache` controller (createQueryBuilder() results
  // do; bare factories report no builder layer).
  const cacheObservability = createCacheObservability({
    getSemanticClient: () => sharedAnalytics,
    getBuilderCache: () => detectBuilderCache(contextQueryBuilder?.current() ?? resolvedQueryBuilder),
  });

  const api = createAPImethods<TQueries, TContext, TAuth>(
    queryEntries as ServeEndpointMap<TQueries, TContext, TAuth>,
    queryLogger,
    router,
    authStrategies,
    globalMiddlewares,
    executeQuery,
    handler,
    basePath,
    cacheObservability,
    () => exportClientContract(clientBindings, clientMountPath),
  ) as HypeQueryAPI<
    ServeEndpointMap<TQueries, TContext, TAuth>
      & ServeSemanticEndpointMap<TMetrics, TDatasets, TContext, TAuth>,
    TContext,
    TAuth
  >;

  // Expose the registered datasets to `hypequery mcp`, so the CLI serves the
  // same semantic model as this entrypoint rather than a second MCP config.
  if (config.datasets) {
    const mcpDatasets = buildSemanticContractSource(config.datasets, config.metrics);
    const restricted = collectMcpRestrictions(config.datasets, config.metrics);
    attachServeMcpSource(api, {
      datasets: mcpDatasets,
      ...(restricted.length > 0 ? { restricted } : {}),
      // Read when MCP starts: `api.use()` may add global middlewares after defineServe.
      globalMiddlewareCount: () => globalMiddlewares.length,
      ...(authStrategies.length > 0
        ? {
          auth: {
            strategies: authStrategies as AuthStrategy<AuthContext>[],
            ...(globalTenantConfig
              ? { tenant: { extract: globalTenantConfig.extract as (auth: AuthContext) => string | null | undefined } }
              : {}),
          },
        }
        : {}),
      resolveAnalytics: () => {
        if (!resolvedQueryBuilder) {
          throw new Error(
            'A query builder is required to execute datasets over MCP. Pass `queryBuilder` '
            + 'to defineServe, or expose it as `context.db`.',
          );
        }
        // MCP never runs the context factory, so a builder that only exists
        // per request is unavailable there. Fail at startup, not on first query.
        if (contextQueryBuilder && !contextQueryBuilder.current()) {
          throw new Error(
            'A query builder is required to execute datasets over MCP, and `context` is a '
            + 'function, so its `db` only exists per HTTP request. Pass `queryBuilder` to serve(), '
            + 'or use a static `context: { db }`.',
          );
        }
        return getAnalytics(resolvedQueryBuilder);
      },
    });
  }

  if (openapiConfig.enabled) {
    const openapiEndpoint = createOpenApiEndpoint(
      openapiConfig.path,
      () => router.list(),
      config.openapi
    );
    router.register(openapiEndpoint);
  }

  if (docsConfig.enabled) {
    const docsEndpoint = createDocsEndpoint(
      docsConfig.path,
      openapiPublicPath,
      config.docs
    );
    router.register(docsEndpoint);
  }

  return api;
};

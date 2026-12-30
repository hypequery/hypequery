/**
 * The deprecated APIs `hypequery upgrade` knows by name. Installed versions
 * older than a deprecation carry no `@deprecated` tag, so each one is listed
 * here; anything else tagged `@deprecated` in an installed `@hypequery/*`
 * package is reported from its tag.
 */
export type SafeFix = 'rename-method' | 'rename-option';

export interface UpgradeRule {
  readonly id: string;
  /** What to use instead, as one imperative sentence. */
  readonly replacement: string;
  /** The release that removes the API. */
  readonly removedIn: string;
  /** A rewrite that cannot change behaviour, when there is one. */
  readonly fix?: { readonly kind: SafeFix; readonly to: string };
}

const CLICKHOUSE = '@hypequery/clickhouse';
const DATASETS = '@hypequery/datasets';
const CLICKHOUSE_3 = '@hypequery/clickhouse 3.0';
const DATASETS_1 = '@hypequery/datasets 1.0';

const METRIC_REPLACEMENT = 'Put the calculation in the dataset\'s `measures` and query the dataset. See https://hypequery.com/docs/datasets/metrics#move-to-dataset-measures';
const LEGACY_DATASET_REPLACEMENT = 'Use `@hypequery/datasets`: `dataset()` and `createDatasetClient({ queryBuilder })`.';

const LEGACY_DATASET_EXPORTS = [
  'dimension', 'metric', 'DimensionOptions', 'MetricOptions', 'DimensionType', 'SimpleDimension', 'DimensionDefinition',
  'Dimension', 'DimensionsMap', 'MetricAggregationType', 'MetricFormat', 'MetricDefinition', 'MetricsMap',
  'DatasetDefinition', 'DatasetsMap', 'TenantConfig', 'DatasetLimits', 'DateRangeValue', 'FilterValue',
  'FilterDefinition', 'Filters', 'SortDirection', 'OrderByDimension', 'OrderByMetric', 'OrderBy', 'DatasetQuery',
  'QueryContext', 'QueryResultMetadata', 'QueryResult', 'InferDimensionType', 'InferMetricType', 'InferQueryRowType',
  'InferQueryResult', 'IntrospectedDimension', 'IntrospectedMetric', 'IntrospectedDataset', 'validateDatasetDefinition',
  'validateDatasets', 'normalizeDimension', 'normalizeDimensions', 'inferDimensionType', 'getDimensionSQL',
  'getMetricSQL', 'getDataset', 'listDatasets', 'hasDataset', 'getDimensionNames', 'getMetricNames', 'hasDimension',
  'hasMetric', 'getDimension', 'getMetric', 'introspectDimension', 'introspectMetric', 'getDatasetSchema',
  'getAllDatasetSchemas', 'summarizeDataset', 'datasetsToJSON', 'summarizeAllDatasets',
  'sql', 'isSQLExpression', 'toSQLString', 'SQLExpression',
] as const;

const legacyDatasetRule: UpgradeRule = {
  id: 'clickhouse-legacy-datasets', replacement: LEGACY_DATASET_REPLACEMENT, removedIn: CLICKHOUSE_3,
};
const renderedSqlRule: UpgradeRule = {
  id: 'clickhouse-rendered-sql',
  replacement: 'Send values as parameters with `compiled` and `param`, or convert a positional call with `toCompiledStatement()`.',
  removedIn: 'a later @hypequery/clickhouse major',
};

/** Exports that move out of the datasets root entry in 1.0. */
const SCHEMA_EXPORTS = [
  'generateDatasetTools', 'toOpenAITools', 'toAISDKTools', 'toMcpTools', 'buildDatasetInputSchema',
  'buildMetricInputSchema', 'buildCanonicalSemanticQuerySchemas', 'toSemanticJsonSchema',
  'DEFAULT_SEMANTIC_QUERY_SCHEMA_LIMITS', 'buildDatasetInputProtocolSchema', 'buildMetricInputProtocolSchema',
  'zodToProtocolSchema', 'ProtocolSchemaAdapterError', 'buildClientContractQuerySchemas',
  'CanonicalSemanticQuerySchemas', 'ClientContractQuerySchemas', 'ClientEndpointQuerySchema',
] as const;

/** Aggregation helpers that only described metrics. */
const AGGREGATION_EXPORTS = [
  'sum', 'count', 'countDistinct', 'approxCountDistinct', 'avg', 'min', 'max', 'percentile', 'median',
  'argMax', 'argMin', 'stddev', 'variance', 'merge',
] as const;

/** Whole module specifiers. */
export const MODULE_RULES: ReadonlyMap<string, UpgradeRule> = new Map([
  [`${CLICKHOUSE}/datasets`, {
    id: 'clickhouse-datasets-entry',
    replacement: 'Pass a query builder to the client: `createDatasetClient({ queryBuilder: createQueryBuilder(config) })`.',
    removedIn: CLICKHOUSE_3,
  }],
  [`${CLICKHOUSE}/cli`, {
    id: 'clickhouse-cli-entry',
    replacement: 'Generate types with `hypequery generate` from `@hypequery/cli`.',
    removedIn: CLICKHOUSE_3,
  }],
]);

/** Named exports, keyed by `<module>#<name>`. */
export const EXPORT_RULES: ReadonlyMap<string, UpgradeRule> = new Map<string, UpgradeRule>([
  [`${CLICKHOUSE}#generateTypes`, {
    id: 'clickhouse-generate-types',
    replacement: 'Generate types with `hypequery generate` from `@hypequery/cli`.',
    removedIn: CLICKHOUSE_3,
  }],
  [`${CLICKHOUSE}#ClickHouseConnection`, {
    id: 'clickhouse-global-connection',
    replacement: 'Pass the connection options to `createQueryBuilder()` and share the builder it returns.',
    removedIn: CLICKHOUSE_3,
  }],
  [`${CLICKHOUSE}#logger`, {
    id: 'clickhouse-global-logger',
    replacement: 'Pass `onQuery` to `createQueryBuilder()`, from @hypequery/clickhouse 2.18.',
    removedIn: CLICKHOUSE_3,
  }],
  [`${CLICKHOUSE}#substituteParameters`, renderedSqlRule],
  [`${CLICKHOUSE}#escapeValue`, renderedSqlRule],
  ...LEGACY_DATASET_EXPORTS.map((name): [string, UpgradeRule] => [`${CLICKHOUSE}#${name}`, legacyDatasetRule]),
  [`${DATASETS}#createInMemoryBackend`, {
    id: 'datasets-backend',
    replacement: 'Pass `queryBuilder` to `createDatasetClient()`. The in-memory backend has no public replacement.',
    removedIn: DATASETS_1,
  }],
  [`${DATASETS}#GRAIN_FUNCTIONS`, {
    id: 'datasets-grain-functions',
    replacement: 'Use `SUPPORTED_TIME_GRAINS` for the list of grains.',
    removedIn: DATASETS_1,
  }],
  ...SCHEMA_EXPORTS.map((name): [string, UpgradeRule] => [`${DATASETS}#${name}`, {
    id: 'datasets-schemas-entry',
    replacement: 'Import it from `@hypequery/datasets/schemas`.',
    removedIn: DATASETS_1,
  }]),
  ...AGGREGATION_EXPORTS.map((name): [string, UpgradeRule] => [`${DATASETS}#${name}`, {
    id: 'datasets-metric',
    replacement: `Declare a measure with \`measure.${name}()\` in the dataset's \`measures\`.`,
    removedIn: DATASETS_1,
  }]),
]);

export interface MemberRule extends UpgradeRule {
  readonly package: string;
  readonly name: string;
  /** Limits the rule to members declared in this class or interface. */
  readonly owner?: RegExp;
  /** Reports only calls with at least this many arguments. */
  readonly minArguments?: number;
}

const metricRule = (pkg: string, name: string, replacement: string): MemberRule => ({
  id: 'datasets-metric', package: pkg, name, replacement, removedIn: DATASETS_1,
});

/** Methods and properties read from a value. */
export const MEMBER_RULES: readonly MemberRule[] = [
  {
    id: 'clickhouse-raw-having', package: CLICKHOUSE, name: 'raw', owner: /^QueryBuilder$/,
    replacement: 'Rename to `havingRaw()`, which does the same thing.',
    removedIn: CLICKHOUSE_3, fix: { kind: 'rename-method', to: 'havingRaw' },
  },
  {
    id: 'clickhouse-positional-having', package: CLICKHOUSE, name: 'having', owner: /^QueryBuilder$/, minArguments: 2,
    replacement: 'Write the condition with `havingRaw()`, or filter in an outer query with `db.from(...)`.',
    removedIn: CLICKHOUSE_3,
  },
  {
    id: 'clickhouse-sql-with-params', package: CLICKHOUSE, name: 'toSQLWithParams', owner: /^QueryBuilder$/,
    replacement: 'Use `compile()`, which returns typed, named parameters.', removedIn: CLICKHOUSE_3,
  },
  {
    id: 'clickhouse-get-config', package: CLICKHOUSE, name: 'getConfig', owner: /^QueryBuilder$/,
    replacement: 'Use `getQueryNode()`, or `toQueryNode()` for the tree used during compilation.', removedIn: CLICKHOUSE_3,
  },
  {
    id: 'clickhouse-raw-query', package: CLICKHOUSE, name: 'rawQuery',
    replacement: 'Use ``db.query(compiled`...`)`` for queries and `db.command(...)` for DDL.', removedIn: CLICKHOUSE_3,
  },
  {
    id: 'clickhouse-raw-stream', package: CLICKHOUSE, name: 'rawStream',
    replacement: 'Use ``db.stream(compiled`...`)``.', removedIn: CLICKHOUSE_3,
  },
  {
    id: 'clickhouse-raw-stream', package: CLICKHOUSE, name: 'rawArrowStream',
    replacement: 'Use ``db.streamArrow(compiled`...`)``.', removedIn: CLICKHOUSE_3,
  },
  metricRule(DATASETS, 'metric', METRIC_REPLACEMENT),
  metricRule('@hypequery/react', 'useMetric', 'Use `useDataset(name, { measures: [...] })` against the dataset endpoint.'),
  metricRule('@hypequery/react', 'useInfiniteMetric', 'Use `useInfiniteDataset(name, { measures: [...] })` against the dataset endpoint.'),
];

export interface OptionRule extends UpgradeRule {
  readonly package: string;
  readonly name: string;
  /** Another option that sets the same thing; when both are present the choice is the author's. */
  readonly conflictsWith?: string;
}

/** Keys of an options object. */
export const OPTION_RULES: readonly OptionRule[] = [
  {
    id: 'clickhouse-host', package: CLICKHOUSE, name: 'host', conflictsWith: 'url',
    replacement: 'Rename to `url`.', removedIn: CLICKHOUSE_3, fix: { kind: 'rename-option', to: 'url' },
  },
  {
    id: 'datasets-backend', package: DATASETS, name: 'backend',
    replacement: 'Pass `queryBuilder` instead: `createDatasetClient({ queryBuilder: createQueryBuilder(config) })`.',
    removedIn: DATASETS_1,
  },
  {
    id: 'datasets-metric', package: DATASETS, name: 'metrics',
    replacement: 'Publish the dataset without `metrics`; its measures are published with it.', removedIn: DATASETS_1,
  },
  {
    id: 'datasets-metric', package: '@hypequery/serve', name: 'metrics',
    replacement: 'Serve the dataset with `datasets` and select the measure in the query.', removedIn: DATASETS_1,
  },
  {
    id: 'datasets-metric', package: '@hypequery/react', name: 'metrics',
    replacement: 'Remove it, and use `useDataset()`.', removedIn: DATASETS_1,
  },
];

/** Executables run from package.json scripts. */
export const SCRIPT_RULES: ReadonlyMap<string, UpgradeRule> = new Map([
  ['hypequery-generate-types', {
    id: 'clickhouse-generate-types-bin',
    replacement: 'Run `hypequery generate` from `@hypequery/cli`.',
    removedIn: CLICKHOUSE_3,
  }],
]);

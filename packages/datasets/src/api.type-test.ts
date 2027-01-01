import { measure as mergeMeasureHelpers, merge as mergeAggregation, type AggregateStateFunction } from './index.js';
import {
  add,
  assertDeployable,
  between,
  buildCanonicalSemanticQuerySchemas,
  buildClientContract,
  buildProtocolDeploymentContract,
  createDatasetClient,
  dataset,
  desc,
  dimension,
  divide,
  eq,
  measure,
  multiply,
  publishDatasets,
  publishToCloud,
  rehydrateProtocolDeploymentContract,
  subtract,
} from './index.js';
import type {
  BaseMetricRef,
  DatasetClient,
  DatasetQuery,
  DatasetQueryResult,
  DatasetMeasureNames,
  DatasetQueryFor,
  DatasetRowFor,
  DatasetSegmentNames,
  DerivedMetricConfig,
  DerivedMetricRef,
  ExecutionContext,
  MeasureOptions,
  MeasureFilterNode,
  DatasetFilterNode,
  MetricFilter,
  MetricQueryFor,
  QueryBuilderFactoryLike,
  SemanticCacheOptions,
  SemanticCacheRuntime,
} from './index.js';

type Assert<T extends true> = T;
type Equal<A, B> =
  (<T>() => T extends A ? 1 : 2) extends
  (<T>() => T extends B ? 1 : 2)
    ? true
    : false;
type HasKey<T, K extends PropertyKey> = K extends keyof T ? true : false;
type DatasetModule = typeof import('./index.js');
type DatasetInternalModule = typeof import('./internal.js');

const Orders = dataset('orders', {
  source: 'orders',
  tenantKey: 'tenant_id',
  timeKey: 'created_at',
  dimensions: {
    id: dimension.string(),
    tenantId: dimension.string({ column: 'tenant_id' }),
    status: dimension.string(),
    amount: dimension.number(),
    createdAt: dimension.timestamp({ column: 'created_at' }),
  },
  measures: {
    revenue: measure.sum('amount'),
    completedRevenue: measure.sum('amount', {
      filters: [eq('status', 'completed')],
    }),
    doubledRevenue: measure.derived({
      uses: { revenue: 'revenue' },
      formula: ({ revenue }) => add(revenue, revenue),
    }),
  },
});

type _DerivedFormulaInputAliasesAreTyped = Assert<
  Equal<keyof Parameters<typeof Orders.derivedMeasures.doubledRevenue.formula>[0], 'revenue'>
>;
type _UnifiedMeasureNamesRemainTyped = Assert<
  Equal<keyof typeof Orders.measures, 'revenue' | 'completedRevenue' | 'doubledRevenue'>
>;
type _UnifiedDerivedFormulaInputsRemainTyped = Assert<
  Equal<keyof Parameters<typeof Orders.measures.doubledRevenue.formula>[0], 'revenue'>
>;

const _SegmentedOrders = dataset('segmentedOrders', {
  source: 'orders',
  dimensions: { status: dimension.string() },
  measures: { revenue: measure.sum('amount') },
  segments: { paid: { filters: [eq('status', 'paid')] } },
});
type _SegmentNamesRemainTyped = Assert<Equal<DatasetSegmentNames<typeof _SegmentedOrders>, 'paid'>>;
const validDatasetSegments: DatasetQueryFor<typeof _SegmentedOrders> = { segments: ['paid'] };
const validMetricSegments: MetricQueryFor<typeof _SegmentedOrders, 'revenue'> = { segments: ['paid'] };
void validDatasetSegments;
void validMetricSegments;
// @ts-expect-error only declared segment names are accepted.
const invalidDatasetSegments: DatasetQueryFor<typeof _SegmentedOrders> = { segments: ['paidd'] };
// @ts-expect-error only declared segment names are accepted on metric queries.
const invalidMetricSegments: MetricQueryFor<typeof _SegmentedOrders, 'revenue'> = { segments: ['paidd'] };
// @ts-expect-error a dataset without segments has no selectable segment names.
const invalidPlainSegments: DatasetQueryFor<typeof Orders> = { segments: ['paid'] };
void invalidDatasetSegments;
void invalidMetricSegments;
void invalidPlainSegments;
// @ts-expect-error standalone metrics may only target base measures.
Orders.metric('invalidDerivedMetric', { measure: 'doubledRevenue' });

dataset('derivedDependency', {
  source: 'orders',
  dimensions: { amount: dimension.number() },
  measures: {
    revenue: measure.sum('amount'),
    doubled: measure.derived({ uses: { value: 'revenue' }, formula: ({ value }) => add(value, value) }),
    withTax: measure.derived({ uses: { value: 'revenue' }, formula: ({ value }) => add(multiply(value, 1.2), subtract(1, divide(value, 100))) }),
    quadrupled: measure.derived({ uses: { value: 'doubled' }, formula: ({ value }) => add(value, value) }),
  },
});
type _DerivedMeasureIsQueryable = Assert<
  Equal<DatasetMeasureNames<typeof Orders>, 'revenue' | 'completedRevenue' | 'doubledRevenue'>
>;

const _WindowOrders = dataset('windowOrders', {
  source: 'orders', timeKey: 'createdAt',
  dimensions: { createdAt: dimension.timestamp(), amount: dimension.number() },
  measures: {
    revenue: measure.sum('amount'),
    trailingRevenue: measure.trailing('revenue', { amount: 7, unit: 'day' }),
    runningRevenue: measure.cumulative('revenue'),
    growth: measure.derived({ uses: { running: 'runningRevenue' }, formula: ({ running }) => add(running, running) }),
  },
});
type _WindowMeasureNamesRemainTyped = Assert<
  Equal<DatasetMeasureNames<typeof _WindowOrders>, 'revenue' | 'trailingRevenue' | 'runningRevenue' | 'growth'>
>;
type _UnifiedWindowRegistryNamesRemainTyped = Assert<
  Equal<keyof typeof _WindowOrders.measures, 'revenue' | 'trailingRevenue' | 'runningRevenue' | 'growth'>
>;
type _WindowReferenceRemainsTyped = Assert<
  Equal<typeof _WindowOrders.measures.runningRevenue.measure, 'revenue'>
>;
type _NoSeparateWindowRegistry = Assert<Equal<HasKey<typeof _WindowOrders, 'windowMeasures'>, false>>;
type _UnselectedWindowIsNotInDefaultResult = Assert<
  Equal<HasKey<DatasetRowFor<typeof _WindowOrders, {}>, 'runningRevenue'>, false>
>;
type _UnselectedWindowFormulaIsNotInDefaultResult = Assert<
  Equal<HasKey<DatasetRowFor<typeof _WindowOrders, {}>, 'growth'>, false>
>;
type _ExplicitlySelectedWindowIsInResult = Assert<
  Equal<HasKey<DatasetRowFor<typeof _WindowOrders, { measures: readonly ['runningRevenue'] }>, 'runningRevenue'>, true>
>;
// @ts-expect-error standalone metrics may only target base measures, even in the unified registry.
_WindowOrders.metric('invalidWindowMetric', { measure: 'runningRevenue' });

// RFC 0034: nested and total measures read another measure of the dataset by name.
const _StagedOrders = dataset('stagedOrders', {
  source: 'orders', timeKey: 'createdAt',
  dimensions: { createdAt: dimension.timestamp(), amount: dimension.number(), sku: dimension.string(), product: dimension.string() },
  measures: {
    revenue: measure.sum('amount'),
    peakSku: measure.nested('revenue', { grain: ['sku'], then: 'max' }),
    avgPeak: measure.nested('peakSku', { grain: ['product'], then: 'avg' }),
    productRevenue: measure.total('revenue', { keep: ['product'] }),
  },
});
type _StagedNamesRemainTyped = Assert<
  Equal<DatasetMeasureNames<typeof _StagedOrders>, 'revenue' | 'peakSku' | 'avgPeak' | 'productRevenue'>
>;
type _StagedReferenceRemainsTyped = Assert<Equal<typeof _StagedOrders.measures.avgPeak.measure, 'peakSku'>>;
type _ExplicitlySelectedStageIsInResult = Assert<
  Equal<HasKey<DatasetRowFor<typeof _StagedOrders, { measures: readonly ['avgPeak'] }>, 'avgPeak'>, true>
>;
dataset('stagedTypos', {
  source: 'orders', dimensions: { sku: dimension.string() },
  measures: {
    revenue: measure.sum('amount'),
    // @ts-expect-error a nested measure reads a measure this dataset declares.
    peakSku: measure.nested('revenu', { grain: ['sku'], then: 'max' }),
  },
});
// @ts-expect-error a total keeps or excludes dimensions, never both.
measure.total('revenue', { keep: ['sku'], exclude: ['sku'] });
// @ts-expect-error a nested measure reduces with sum, avg, min or max.
measure.nested('revenue', { grain: ['sku'], then: 'median' });
dataset('invalidWindowInput', {
  source: 'orders', timeKey: 'createdAt',
  dimensions: { createdAt: dimension.timestamp(), amount: dimension.number() },
  measures: {
    revenue: measure.sum('amount'),
    growth: measure.derived({ uses: { value: 'revenue' }, formula: ({ value }) => add(value, value) }),
    // @ts-expect-error a window must wrap a base measure.
    invalid: measure.cumulative('growth'),
  },
});
type _UnselectedDerivedMeasureIsNotInDefaultResult = Assert<
  Equal<HasKey<DatasetRowFor<typeof Orders, {}>, 'doubledRevenue'>, false>
>;
assertDeployable(Orders);
const deploymentContract = buildProtocolDeploymentContract([Orders]);
type _DeploymentContractVersion = Assert<Equal<typeof deploymentContract.version, 2 | 3>>;
rehydrateProtocolDeploymentContract(deploymentContract);

dataset('invalidDependency', {
  source: 'orders',
  dimensions: { amount: dimension.number() },
  measures: {
    revenue: measure.sum('amount'),
    // @ts-expect-error derived inputs must name a base measure on this dataset.
    typo: measure.derived({ uses: { value: 'reveneu' }, formula: ({ value }) => add(value, value) }),
  },
});

dataset('crossDatasetDependency', {
  source: 'orders',
  dimensions: { amount: dimension.number() },
  measures: {
    revenue: measure.sum('amount'),
    // @ts-expect-error qualified references cannot name measures from another dataset.
    foreign: measure.derived({ uses: { value: 'other.revenue' }, formula: ({ value }) => add(value, value) }),
  },
});

dataset('missingBaseMeasures', {
  source: 'orders',
  dimensions: { amount: dimension.number() },
  measures: {
    // @ts-expect-error a dataset without base measures cannot define a derived input.
    invalid: measure.derived({ uses: { value: 'revenue' }, formula: ({ value }) => add(value, value) }),
  },
});

const Customers = dataset('customers', {
  source: 'customers',
  dimensions: {
    id: dimension.string(),
    status: dimension.string(),
  },
  measures: {
    customerCount: measure.count('id'),
  },
});

const revenueMetric = Orders.metric('revenueMetric', { measure: 'revenue' });
const completedRevenueMetric = Orders.metric('completedRevenueMetric', { measure: 'completedRevenue' });
const averageRevenueMetric = Orders.metric('averageRevenueMetric', {
  uses: { revenue: revenueMetric, completedRevenue: completedRevenueMetric },
  formula: ({ revenue, completedRevenue }) => add(revenue, completedRevenue),
});
const customerCountMetric = Customers.metric('customerCountMetric', { measure: 'customerCount' });

const _publishedDatasets = publishDatasets()
  .publish(Orders, { metrics: { revenue: revenueMetric } })
  .publish(Customers, {
    alias: 'accounts',
    metrics: { customers: customerCountMetric },
  })
  .build();

const _cloudPublication = publishToCloud({
  datasets: { Orders, Customers },
  access: { roles: [], scopes: [] },
});
type _CloudPublicationHasDatasets = Assert<
  Equal<typeof _cloudPublication['kind'], 'hypequery-deployment'>
>;

const _clientContract = buildClientContract(_cloudPublication, {
  view: 'authorized',
  profile: { maxLimit: 100, defaultTimezone: 'UTC' },
  include: dataset => dataset.tenant.kind === 'not-required',
});
type _ClientContractIsSigned = Assert<
  Equal<typeof _clientContract.contract['kind'], 'hypequery-client-contract'>
>;
// @ts-expect-error a client contract is built from a deployment contract, not a dataset
buildClientContract(Orders);
// @ts-expect-error views are build or authorized
buildClientContract(_cloudPublication, { view: 'public' });
buildClientContract(_cloudPublication, { capabilities: { having: true, timezone: false } });
// @ts-expect-error capabilities are named flags
buildClientContract(_cloudPublication, { capabilities: { segments: true } });

type _PublishedDatasetAliasesAreLiteral = Assert<
  Equal<keyof typeof _publishedDatasets, 'orders' | 'accounts'>
>;
type _PublishedMetricAliasesAreLiteral = Assert<
  Equal<keyof typeof _publishedDatasets.orders.metrics, 'revenue'>
>;
type _PublishedMetricNameMatchesAlias = Assert<
  Equal<typeof _publishedDatasets.orders.metrics.revenue.name, 'revenue'>
>;
type _PublishedDatasetNameMatchesAlias = Assert<
  Equal<typeof _publishedDatasets.accounts.name, 'accounts'>
>;
type _PublishedMetricDatasetNameMatchesAlias = Assert<
  Equal<typeof _publishedDatasets.accounts.metrics.customers.datasetName, 'accounts'>
>;

// @ts-expect-error published metrics must belong to the dataset being published.
publishDatasets().publish(Orders, { metrics: { customerCountMetric } });

const canonicalSchemas = buildCanonicalSemanticQuerySchemas({
  orders: { ...Orders, metrics: { revenueMetric } },
});
canonicalSchemas.queryDataset.parse({ dataset: 'orders', measures: ['revenue'] });
const _manifestHash: string = canonicalSchemas.manifestHash;
const _statusFilter = eq('status', 'completed');
const _createdAtRange = between('createdAt', '2025-01-01', '2025-01-31');
const _revenueSort = desc('revenueMetric');

type _MeasureOptionsIncludeFilters = Assert<
  Equal<HasKey<MeasureOptions, 'filters'>, true>
>;
type _MeasureFilterType = Assert<
  Equal<MeasureOptions['filters'], MeasureFilterNode[] | undefined>
>;
type _MeasureFilterNodeIsAGroupOrComparison = Assert<
  Equal<MeasureFilterNode, DatasetFilterNode<MetricFilter>>
>;
type _TenantRuntimeShape = Assert<
  Equal<NonNullable<NonNullable<ExecutionContext['runtime']>['tenant']>, string | { id: string } | { in: string[] } | { scope: 'all' }>
>;
type _CacheRuntimeIncludesScope = Assert<
  Equal<NonNullable<ExecutionContext['cache']>, false | SemanticCacheRuntime>
>;
type _CacheRuntimeScopeType = Assert<
  Equal<SemanticCacheRuntime['scope'], string | undefined>
>;
type _CacheOptionsScopeType = Assert<
  Equal<SemanticCacheOptions['scope'], string | undefined>
>;
type _DatasetHasNoQueryMethod = Assert<
  Equal<HasKey<typeof Orders, 'query'>, false>
>;
type _RootExportOmitsBuildDatasetQueryBuilder = Assert<
  Equal<HasKey<DatasetModule, 'buildDatasetQueryBuilder'>, false>
>;
type _RootExportOmitsRunDatasetQuery = Assert<
  Equal<HasKey<DatasetModule, 'runDatasetQuery'>, false>
>;
type _RootExportOmitsValidateDatasetQuery = Assert<
  Equal<HasKey<DatasetModule, 'validateDatasetQuery'>, false>
>;
type _RootExportIncludesCreateDatasetClient = Assert<
  Equal<HasKey<DatasetModule, 'createDatasetClient'>, true>
>;
type _RootExportOmitsCreateExecutor = Assert<
  Equal<HasKey<DatasetModule, 'createExecutor'>, false>
>;
type _RootExportOmitsSemanticExecutor = Assert<
  Equal<HasKey<DatasetModule, 'SemanticExecutor'>, false>
>;
type _RootExportOmitsMetricExecutor = Assert<
  Equal<HasKey<DatasetModule, 'MetricExecutor'>, false>
>;
type _InternalDatasetQueryTypeCompiles = import('./internal.js').DatasetQuery;
type _InternalExportIncludesBuildDatasetQueryBuilder = Assert<
  Equal<HasKey<DatasetInternalModule, 'buildDatasetQueryBuilder'>, true>
>;
type _InternalExportIncludesRunDatasetQuery = Assert<
  Equal<HasKey<DatasetInternalModule, 'runDatasetQuery'>, true>
>;
type _RootExportOmitsPlannerHelper = Assert<
  Equal<HasKey<DatasetModule, 'applyMeasureDefinition'>, false>
>;
type _DatasetNameLiteralIsPreserved = Assert<
  Equal<typeof Orders.name, 'orders'>
>;
type _BaseMetricDatasetNameLiteral = Assert<
  Equal<typeof revenueMetric['datasetName'], 'orders'>
>;
type _BaseMetricRefKind = Assert<
  Equal<typeof revenueMetric, BaseMetricRef<'orders', 'revenueMetric', typeof Orders>>
>;
type _DerivedMetricRefKind = Assert<
  Equal<typeof averageRevenueMetric, DerivedMetricRef<'orders', 'averageRevenueMetric', typeof Orders>>
>;
type _DerivedUsesRequireBaseMetricsFromSameDataset = Assert<
  Equal<DerivedMetricConfig<'orders'>['uses'], Record<string, BaseMetricRef<'orders'>>>
>;
type _OtherDatasetBaseMetricDatasetName = Assert<
  Equal<typeof customerCountMetric['datasetName'], 'customers'>
>;
type _EqPreservesFieldLiteral = Assert<
  Equal<typeof _statusFilter['field'], 'status'>
>;
type _EqPreservesValueLiteral = Assert<
  Equal<typeof _statusFilter['value'], 'completed'>
>;
type _BetweenPreservesTupleValue = Assert<
  Equal<typeof _createdAtRange['value'], ['2025-01-01', '2025-01-31']>
>;
type _DescPreservesFieldLiteral = Assert<
  Equal<typeof _revenueSort['field'], 'revenueMetric'>
>;

Orders.metric('validDerivedMetric', {
  uses: { revenue: revenueMetric },
  formula: ({ revenue }) => add(revenue, revenue),
});

// @ts-expect-error derived metrics can only use base metrics from the same dataset.
Orders.metric('invalidCrossDatasetDerivedMetric', {
  uses: { customerCount: customerCountMetric },
  formula: () => add('customerCount', 'customerCount'),
});

// @ts-expect-error derived metrics can only use base metrics, not derived metric refs.
Orders.metric('invalidDerivedFromDerivedMetric', {
  uses: { averageRevenue: averageRevenueMetric },
  formula: () => add('averageRevenue', 'averageRevenue'),
});

const runtimeContext: ExecutionContext = {
  runtime: {
    tenant: 'tenant-1',
  },
};

const abortableContext: ExecutionContext = {
  abortSignal: new AbortController().signal,
};
void abortableContext;

const _legacyTenantRuntimeContext: ExecutionContext = {
  runtime: {
    tenant: { id: 'tenant-1' },
  },
};

const _tenantSetRuntimeContext: ExecutionContext = {
  runtime: {
    tenant: { in: ['tenant-1', 'tenant-2'] },
  },
};

const _crossTenantRuntimeContext: ExecutionContext = {
  runtime: {
    tenant: { scope: 'all' },
  },
};

const builderFactory: QueryBuilderFactoryLike = {
  table: () => ({
    select: () => builderFactory.table('orders'),
    sum: () => builderFactory.table('orders'),
    count: () => builderFactory.table('orders'),
    countDistinct: () => builderFactory.table('orders'),
    avg: () => builderFactory.table('orders'),
    min: () => builderFactory.table('orders'),
    max: () => builderFactory.table('orders'),
    argMax: () => builderFactory.table('orders'),
    argMin: () => builderFactory.table('orders'),
    quantile: () => builderFactory.table('orders'),
    stddev: () => builderFactory.table('orders'),
    variance: () => builderFactory.table('orders'),
    where: () => builderFactory.table('orders'),
    leftJoin: () => builderFactory.table('orders'),
    groupBy: () => builderFactory.table('orders'),
    orderBy: () => builderFactory.table('orders'),
    limit: () => builderFactory.table('orders'),
    offset: () => builderFactory.table('orders'),
    toSQLWithParams: () => ({ sql: 'SELECT 1', parameters: [] }),
    execute: async () => [],
  }),
  rawQuery: async () => [],
};

const analytics = createDatasetClient({ queryBuilder: builderFactory });
const _datasetCompilation = analytics.compileDataset(Orders, { measures: ['doubledRevenue'] });
type _DatasetCompilationSQLIsString = Assert<Equal<typeof _datasetCompilation.sql, string>>;
// @ts-expect-error compilation accepts declared dataset measures only.
analytics.compileDataset(Orders, { measures: ['missing'] });
// @ts-expect-error compilation accepts declared dataset dimensions only.
analytics.compileDataset(Orders, { dimensions: ['missing'] });
// @ts-expect-error standalone metric handles are not dataset compilation targets.
analytics.compileDataset(Orders.metric('revenue', { measure: 'revenue' }));
const explicitAnalytics: DatasetClient = analytics;
const datasetQuery: DatasetQuery = { dimensions: ['status'], measures: ['revenue'] };

analytics.validate(revenueMetric, { dimensions: ['status'] }, runtimeContext);
analytics.toSQL(completedRevenueMetric, { dimensions: ['status'] }, runtimeContext);
analytics.toSQL(revenueMetric, { orderBy: [desc('revenueMetric')] }, runtimeContext);
analytics.validate(Orders, datasetQuery, runtimeContext);
analytics.toSQL(Orders, datasetQuery, runtimeContext);
void analytics.execute<DatasetQueryResult['data'][number]>(Orders, datasetQuery, runtimeContext);

void runtimeContext;
void explicitAnalytics;

// -----------------------------------------------------------------------------
// Schema-typed builder acceptance (QueryBuilderFactoryInput)
//
// Simulates the shape of a schema-typed builder (e.g. createQueryBuilder<S>
// from @hypequery/clickhouse): literal column params, overloaded `where` with
// an expression-builder first overload, and a concrete `execute()` row type.
// Such builders cannot satisfy QueryBuilderFactoryLike structurally, but must
// be accepted by the public entry points. The real-builder counterpart lives
// in packages/clickhouse/type-tests/datasets-protocol.test.ts.
// -----------------------------------------------------------------------------

interface SimulatedTypedRow { id: number; status: string; amount: number }

interface SimulatedTypedBuilder {
  select(columns: ReadonlyArray<'id' | 'status' | 'amount'>): SimulatedTypedBuilder;
  sum<C extends 'amount' | 'id'>(column: C, alias?: string): SimulatedTypedBuilder;
  count(column: 'id' | 'status' | 'amount', alias?: string): SimulatedTypedBuilder;
  countDistinct(column: 'id' | 'status' | 'amount', alias?: string): SimulatedTypedBuilder;
  avg(column: 'amount', alias?: string): SimulatedTypedBuilder;
  min(column: 'amount', alias?: string): SimulatedTypedBuilder;
  max(column: 'amount', alias?: string): SimulatedTypedBuilder;
  where(expressionBuilder: (expr: { col: 'id' | 'status' | 'amount' }) => boolean): SimulatedTypedBuilder;
  where<C extends 'id' | 'status' | 'amount'>(column: C, operator: 'eq' | 'gt', value: SimulatedTypedRow[C]): SimulatedTypedBuilder;
  groupBy(columns: 'id' | 'status' | 'amount' | Array<'id' | 'status' | 'amount'>): SimulatedTypedBuilder;
  orderBy(column: 'id' | 'status' | 'amount', direction?: 'ASC' | 'DESC'): SimulatedTypedBuilder;
  limit(count: number): SimulatedTypedBuilder;
  offset(count: number): SimulatedTypedBuilder;
  toSQLWithParams(): { sql: string; parameters: unknown[] };
  execute(): Promise<SimulatedTypedRow[]>;
}

interface SimulatedTypedFactory {
  table<T extends 'orders'>(name: T): SimulatedTypedBuilder;
  rawQuery<T = SimulatedTypedRow>(sql: string, params?: unknown[]): Promise<T[]>;
}

declare const simulatedTypedFactory: SimulatedTypedFactory;

// Sanity: the simulated shape reproduces the original incompatibility.
// @ts-expect-error a schema-typed builder does not satisfy the strict protocol
const strictRejection: QueryBuilderFactoryLike = simulatedTypedFactory;

const typedAccepted: import('./index.js').QueryBuilderFactoryInput = simulatedTypedFactory;
const typedClient = createDatasetClient({ queryBuilder: simulatedTypedFactory });
const typedRuntime: ExecutionContext = { runtime: { builderFactory: simulatedTypedFactory } };

// @ts-expect-error non-builder objects are still rejected
const rejectedFactory: import('./index.js').QueryBuilderFactoryInput = { notABuilder: true };

void strictRejection;
void typedAccepted;
void typedClient;
void typedRuntime;
void rejectedFactory;

// ---------------------------------------------------------------------------
// Portable execution exclusions carry a named reason (HQ-45)
// ---------------------------------------------------------------------------

import {
  PortableExecutionUnsupportedError as PortableUnsupported,
  UNSUPPORTED_CONTRACT_REASONS as REASONS,
  UnsupportedContractFeatureError as ContractFeatureError,
  type UnsupportedContractReason as ContractReason,
} from './index.js';

const namedReason: ContractReason = REASONS.ambiguousMeasureSql;
const literalReason: ContractReason = 'HQ_PORTABLE_DATASET_NOT_ACTIVATED';
// @ts-expect-error an unnamed reason is not an exclusion
const unnamedReason: ContractReason = 'HQ_PORTABLE_SOMETHING_ELSE';
const featureReason: ContractReason | undefined = new ContractFeatureError('orders', 'metric', 'detail', namedReason).reason;
// The three-argument constructor stays valid for existing callers.
const legacyFeatureError = new ContractFeatureError('orders', 'metric', 'detail');
const executionReason: ContractReason | undefined = new PortableUnsupported('message', { reason: literalReason }).reason;

void unnamedReason;
void featureReason;
void legacyFeatureError;
void executionReason;

// `final` is an optional boolean on dataset definitions and instances.
const _FinalSubscriptions = dataset('finalSubscriptions', {
  source: 'subscriptions',
  final: true,
  dimensions: { status: dimension.string() },
  measures: { mrr: measure.sum('mrr') },
});
type _FinalFlag = Assert<Equal<typeof _FinalSubscriptions.final, boolean | undefined>>;
dataset('notFinal', {
  source: 'subscriptions',
  // @ts-expect-error final must be a boolean
  final: 'yes',
  dimensions: { status: dimension.string() },
});

// ── merge measures (AggregatingMergeTree states) ─────────────────────────────

const mergedUsers = mergeMeasureHelpers.merge('uniq', 'users');
const mergedAggregation: 'merge' = mergedUsers.aggregation;
const mergedStateFunction: 'uniq' = mergedUsers.stateFunction;
const mergedField: 'users' = mergedUsers.field;
const allowlisted: AggregateStateFunction = 'groupBitmap';
// @ts-expect-error only allowlisted, non-parametric state functions can be merged.
mergeMeasureHelpers.merge('quantile', 'latency');
// @ts-expect-error a merge measure cannot carry filters: it would need -MergeIf.
mergeMeasureHelpers.merge('uniq', 'users', { filters: [{ field: 'kind', operator: 'eq', value: 'x' }] });
// @ts-expect-error a merge measure reads a stored state column, never raw sql.
mergeMeasureHelpers.merge('sum', 'total', { sql: 'total * 2' });
const mergedSpec = mergeAggregation('uniqExact', 'users');
// @ts-expect-error metric configs use the same allowlist.
mergeAggregation('groupArray', 'users');

void mergedAggregation;
void mergedStateFunction;
void mergedField;
void allowlisted;
void mergedSpec;

// RFC 0028: a source may be a SQL query with declared dependencies and columns.
const sqlSourced = dataset('activity_types', {
  source: {
    sql: 'SELECT tenant_id, step FROM app.events',
    dependencies: ['app.events'],
    columns: { tenant_id: 'string', step: 'string' },
  },
  tenantKey: 'tenant_id',
  dimensions: { step: dimension.string() },
  measures: { steps: measure.count('step') },
});
const sqlSourceAlias: string = sqlSourced.source;
const sqlSourceColumns: Readonly<Record<string, 'string' | 'number' | 'boolean' | 'timestamp'>> | undefined = sqlSourced.sqlSource?.columns;
dataset('activity_types_bad', {
  source: {
    sql: 'SELECT step FROM app.events',
    dependencies: ['app.events'],
    // @ts-expect-error column types are dataset field types.
    columns: { step: 'text' },
  },
  dimensions: { step: dimension.string() },
});
// @ts-expect-error a SQL source declares the tables it reads.
dataset('activity_types_no_dependencies', { source: { sql: 'SELECT 1 AS a', columns: { a: 'number' } }, dimensions: {} });

void sqlSourceAlias;
void sqlSourceColumns;

// Arithmetic takes input names, numbers and formulas, and nothing else.
add('value', 1);
// @ts-expect-error a boolean is not an arithmetic operand
add('value', true);
// @ts-expect-error neither is null
multiply(null, 2);

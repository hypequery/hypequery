/**
 * How a dataset's rows are resolved, as the deployment contract carries it
 * (RFC 0021). `{ kind: 'final' }` reads the source with `FINAL`, and is what the
 * deprecated `final: true` means; naming the engine also filters the resolved rows by its deletion or sign
 * column, so only current rows remain.
 */
export type RowResolution =
  | { readonly kind: 'final' }
  | { readonly kind: 'final'; readonly engine: 'replacing'; readonly deletedColumn?: string }
  | { readonly kind: 'final'; readonly engine: 'collapsing' | 'versioned-collapsing'; readonly signColumn: string };
import type { QueryableRelationshipMeasureNames, RelationshipMeasureDefinition } from './utils/relationship-measure-types.js';
import type {
  DatasetCalculationColumn,
  DatasetQueryCalculation,
  DatasetQueryLimitBy,
  DatasetQueryOtherBucket,
} from './utils/query-calculation-types.js';
import type { DatasetFilterFor } from './utils/dataset-filter-types.js';
import type { QueryBuilderFactoryInput } from './query-builder-protocol.js';
import type { SemanticCacheMetaInfo, SemanticCacheRuntime } from './cache/semantic-query-cache.js';
import type { SemanticExpression } from './semantic-expression.js';
import type { AggregateStateFunction } from './utils/aggregate-state-functions.js';

export type FieldType = 'string' | 'number' | 'boolean' | 'timestamp';
export type DimensionType = FieldType;

export type SemanticSensitivity = 'public' | 'internal' | 'confidential' | 'restricted';

/** Descriptive metadata shared by datasets, dimensions, measures, and metrics. */
export interface SemanticMetadata {
  examples?: readonly string[];
  synonyms?: readonly string[];
  format?: string;
  unit?: string;
  currency?: string;
  sensitivity?: SemanticSensitivity;
}

export interface DatasetFreshness {
  /** Maximum expected age of the underlying data. */
  maxAgeSeconds: number;
}

export interface DatasetDefaults {
  dimensions?: readonly string[];
  timeGrain?: TimeGrain;
}

export interface DimensionOptions extends SemanticMetadata {
  label?: string;
  description?: string;
  column?: string;
  sql?: string;
  /** Identifiers referenced by `sql`; required when producing a protocol artifact. */
  dependencies?: readonly string[];
  filterable?: boolean;
  groupable?: boolean;
}

export interface DimensionDefinition<TType extends DimensionType = DimensionType> extends SemanticMetadata {
  __type: 'field_definition';
  fieldType: TType;
  label?: string;
  description?: string;
  column?: string;
  sql?: string;
  /** Identifiers referenced by `sql`; required when producing a protocol artifact. */
  dependencies?: readonly string[];
  filterable?: boolean;
  groupable?: boolean;
}

export type InferDimensionType<T extends DimensionDefinition> =
  T['fieldType'] extends 'string' ? string :
  T['fieldType'] extends 'number' ? number :
  T['fieldType'] extends 'boolean' ? boolean :
  T['fieldType'] extends 'timestamp' ? string :
  never;

/**
 * A dimension's value in a query result row, as returned over the wire.
 *
 * Dimensions pass through ClickHouse JSON unnormalized: the built-in adapter
 * quotes Int64 and wider integers as strings to keep their precision, and
 * Nullable columns yield null. A dataset declares neither column types nor
 * nullability, so numeric dimensions are `number | string` and every dimension
 * may be null. Use {@link InferDimensionType} for the declared value type.
 */
export type DimensionResultValue<T extends DimensionDefinition> =
  | (T['fieldType'] extends 'number' ? number | string : InferDimensionType<T>)
  | null;

export type RelationshipKind = 'belongsTo' | 'hasMany' | 'hasOne';

/** One physical source/target column equality in a relationship key. */
export interface RelationshipKey {
  readonly from: string;
  readonly to: string;
}

/** Existing single-key syntax or an explicit non-empty composite key. */
export type RelationshipJoin =
  | { from: string; to: string; keys?: never }
  | { keys: readonly [RelationshipKey, ...RelationshipKey[]]; from?: never; to?: never };

export interface RelationshipDefinition<
  TTarget extends { __type: 'dataset'; name: string } = { __type: 'dataset'; name: string },
  TKind extends RelationshipKind = RelationshipKind,
> {
  __type: 'relationship';
  kind: TKind;
  target: () => TTarget;
  /** First pair, retained for compatibility. Composite consumers must use keys. */
  from: string;
  to: string;
  keys?: readonly [RelationshipKey, ...RelationshipKey[]];
}

export type AggregationType =
  | 'sum'
  | 'count'
  | 'countDistinct'
  | 'avg'
  | 'min'
  | 'max'
  | 'argMax'
  | 'argMin'
  | 'percentile'
  | 'stddev'
  | 'variance'
  /** Estimated distinct count (ClickHouse `uniq`); results carry `approximate`. */
  | 'approxCountDistinct'
  /**
   * Finalize stored aggregate states (`AggregateFunction` columns of an
   * AggregatingMergeTree table) with the `-Merge` combinator of `stateFunction`.
   */
  | 'merge';
export type MeasureAggregation = AggregationType;

export interface AggregationSpec {
  __type: 'aggregation_spec';
  aggregation: AggregationType;
  field: string;
  /** Second column for argMax/argMin: the field whose extreme selects the row. */
  argField?: string;
  /** Percentile level in [0, 1]. Required when aggregation is 'percentile'. */
  level?: number;
  /** State function whose `-Merge` reads the column. Required when aggregation is 'merge'. */
  stateFunction?: AggregateStateFunction;
  sql?: string;
  /** An implicit AND of comparisons and `and` / `or` / `not` groups. */
  filters?: MeasureFilterNode[];
}

export interface MeasureOptions extends SemanticMetadata {
  sql?: string;
  /** Identifiers referenced by `sql`; required when producing a protocol artifact. */
  dependencies?: readonly string[];
  label?: string;
  description?: string;
  /** An implicit AND of comparisons and `and` / `or` / `not` groups. */
  filters?: MeasureFilterNode[];
}

export interface MeasureDefinition extends SemanticMetadata {
  __type: 'measure_definition';
  aggregation: MeasureAggregation;
  field: string;
  /** Second column for argMax/argMin: the field whose extreme selects the row. */
  argField?: string;
  /** Percentile level in [0, 1]. Required when aggregation is 'percentile'. */
  level?: number;
  /** State function whose `-Merge` reads the column. Required when aggregation is 'merge'. */
  stateFunction?: AggregateStateFunction;
  sql?: string;
  /** Identifiers referenced by `sql`; required when producing a protocol artifact. */
  dependencies?: readonly string[];
  label?: string;
  description?: string;
  /** An implicit AND of comparisons and `and` / `or` / `not` groups. */
  filters?: MeasureFilterNode[];
}

/**
 * A measure's fixed filter: a comparison, or an `and` / `or` / `not` group of
 * them. Published as an RFC 0003 `logical` expression, so a contract authored
 * elsewhere with one rehydrates to the same SQL.
 */
export type MeasureFilterNode = DatasetFilterNode<MetricFilter>;

export type DerivedMeasureUses<TMeasureName extends string = string> =
  Readonly<Record<string, TMeasureName>>;

export interface DerivedMeasureOptions<
  TUses extends DerivedMeasureUses = DerivedMeasureUses,
> extends SemanticMetadata {
  uses: TUses;
  formula: (inputs: { readonly [Alias in keyof TUses]: string }) => FormulaExpr;
  label?: string;
  description?: string;
}

export interface DerivedMeasureDefinition<
  TUses extends DerivedMeasureUses = DerivedMeasureUses,
> extends SemanticMetadata {
  __type: 'derived_measure_definition';
  uses: TUses;
  formula: {
    invoke(inputs: { readonly [Alias in keyof TUses]: string }): FormulaExpr;
  }['invoke'];
  label?: string;
  description?: string;
}

/** A positive whole-number interval used by a window or shift measure. */
export interface MeasureTimeInterval {
  readonly amount: number;
  readonly unit: TimeGrain;
}

interface WindowMeasureCommon<TMeasureName extends string = string> extends SemanticMetadata {
  readonly __type: 'window_measure_definition';
  /** The base measure on this dataset whose rows are re-aggregated. */
  readonly measure: TMeasureName;
  readonly label?: string;
  readonly description?: string;
}

export type WindowMeasureMode =
  | { readonly trailing: MeasureTimeInterval; readonly toDate?: never; readonly cumulative?: never }
  | { readonly toDate: Exclude<TimeGrain, 'minute'>; readonly trailing?: never; readonly cumulative?: never }
  | { readonly cumulative: true; readonly trailing?: never; readonly toDate?: never };

export type WindowMeasureDefinition<TMeasureName extends string = string> =
  WindowMeasureCommon<TMeasureName> & WindowMeasureMode;

/** Evaluate a base measure over an earlier aligned bucket. */
export interface ShiftMeasureDefinition<TMeasureName extends string = string> extends SemanticMetadata {
  readonly __type: 'shift_measure_definition';
  readonly measure: TMeasureName;
  readonly interval: MeasureTimeInterval;
  readonly label?: string;
  readonly description?: string;
}

/** How a nested measure reduces its per-grain values (RFC 0034). */
export type NestedMeasureReduction = 'sum' | 'avg' | 'min' | 'max';

/**
 * A measure evaluated per the query's grouping plus `grain` (and a finer time
 * bucket with `timeGrain`), then reduced to the query's grouping with `then`
 * (RFC 0034).
 */
export interface NestedMeasureDefinition<TMeasureName extends string = string> extends SemanticMetadata {
  readonly __type: 'nested_measure_definition';
  /** The measure of this dataset evaluated per grain group: base, derived, nested or total. */
  readonly measure: TMeasureName;
  /** Local dimensions the first stage adds to the query's grouping. */
  readonly grain: readonly string[];
  /** Also group the first stage by the time key truncated to this grain. */
  readonly timeGrain?: TimeGrain;
  /** Count calendar buckets with no rows as 0 (needs `timeGrain`, a sum or count input, and a bounded range). */
  readonly fillTimeGrain?: true;
  readonly then: NestedMeasureReduction;
  readonly label?: string;
  readonly description?: string;
}

/**
 * A measure at a coarser grouping, repeated on every row of it (RFC 0034):
 * `keep` lists the query dimensions it keeps, `exclude` the ones it drops.
 * The query's period is always kept.
 */
export type TotalMeasureDefinition<TMeasureName extends string = string> = SemanticMetadata & {
  readonly __type: 'total_measure_definition';
  readonly measure: TMeasureName;
  /**
   * The caller's filters on the dimensions the total drops don't narrow it,
   * so a share of the total stays a share of everything. Tenant scope, row
   * policies, enforced constraints and segments still apply.
   */
  readonly removeFilters?: true;
  readonly label?: string;
  readonly description?: string;
} & (
  | { readonly keep: readonly string[]; readonly exclude?: never }
  | { readonly exclude: readonly string[]; readonly keep?: never }
);

/** Nested and total measures: computed in more than one grouped stage (RFC 0034). */
export type MultiStageMeasureDefinition = NestedMeasureDefinition | TotalMeasureDefinition;

export type DatasetMeasureDefinition =
  | MeasureDefinition
  | DerivedMeasureDefinition
  | WindowMeasureDefinition
  | ShiftMeasureDefinition
  | NestedMeasureDefinition
  | TotalMeasureDefinition;

/** Aggregate measures can back windows, shifts, and standalone metrics. */
export type BaseMeasureNames<TMeasures> = {
  [Name in keyof TMeasures]: Extract<TMeasures[Name], MeasureDefinition> extends never ? never : Name;
}[keyof TMeasures] & string;

export type BaseMeasures<TMeasures> = {
  [Name in keyof TMeasures as Extract<TMeasures[Name], MeasureDefinition> extends never ? never : Name]:
    Extract<TMeasures[Name], MeasureDefinition>;
};

export type DerivedMeasures<TMeasures> = {
  [Name in keyof TMeasures as Extract<TMeasures[Name], DerivedMeasureDefinition> extends never ? never : Name]:
    Extract<TMeasures[Name], DerivedMeasureDefinition>;
};

export type WindowMeasures<TMeasures> = {
  [Name in keyof TMeasures as Extract<TMeasures[Name], WindowMeasureDefinition> extends never ? never : Name]:
    Extract<TMeasures[Name], WindowMeasureDefinition>;
};

type CheckedDatasetMeasures<TMeasures> = {
  [Name in keyof TMeasures]: TMeasures[Name] extends DerivedMeasureDefinition<infer TUses>
    ? TMeasures[Name] & { readonly uses: { readonly [Alias in keyof TUses]: Exclude<keyof TMeasures & string, Name> } }
    : TMeasures[Name] extends WindowMeasureDefinition
      ? TMeasures[Name] & { readonly measure: BaseMeasureNames<TMeasures> }
    : TMeasures[Name] extends ShiftMeasureDefinition
      ? TMeasures[Name] & { readonly measure: Exclude<keyof TMeasures & string, Name> }
    : TMeasures[Name] extends NestedMeasureDefinition | TotalMeasureDefinition
      ? TMeasures[Name] & { readonly measure: Exclude<keyof TMeasures & string, Name> }
    : TMeasures[Name];
};

export type FormulaExpr = {
  __type: 'formula_expr';
  expression: SemanticExpression;
  toSQL: () => string;
};

/** @deprecated Standalone metrics are removed with `@hypequery/datasets` 1.0. Put the calculation in the dataset's `measures` and query the dataset. See https://hypequery.com/docs/datasets/metrics#move-to-dataset-measures */
export interface DerivedMetricSpec<TDatasetName extends string = string> {
  __type: 'derived_metric_spec';
  uses: Record<string, BaseMetricRef<TDatasetName>>;
  formula: (inputs: Record<string, string>) => FormulaExpr;
}

/**
 * The wide dataset instance used as the default `TDataset` for a metric ref.
 * Refs created via `DatasetInstance.metric()` carry their dataset's concrete
 * dimension/measure types instead, enabling field-level typing downstream.
 */
export type DefaultMetricDataset<TDatasetName extends string = string> =
  DatasetInstance<
    Record<string, DimensionDefinition>,
    Record<string, DatasetMeasureDefinition>,
    Record<string, RelationshipDefinition>,
    TDatasetName
  >;

/** @deprecated Standalone metrics are removed with `@hypequery/datasets` 1.0. Put the calculation in the dataset's `measures` and query the dataset. See https://hypequery.com/docs/datasets/metrics#move-to-dataset-measures */
export interface MetricRef<
  TDatasetName extends string = string,
  TMetricName extends string = string,
  TSpec extends AggregationSpec | DerivedMetricSpec<TDatasetName> = AggregationSpec | DerivedMetricSpec<TDatasetName>,
  TDataset extends DatasetInstance<any, any, any, TDatasetName> = DefaultMetricDataset<TDatasetName>,
> {
  __type: 'metric_ref';
  datasetName: TDatasetName;
  name: TMetricName;
  spec: TSpec;
  label?: string;
  description?: string;
  examples?: readonly string[];
  synonyms?: readonly string[];
  format?: string;
  unit?: string;
  currency?: string;
  sensitivity?: SemanticSensitivity;
  dataset: TDataset;
  by(grain: TimeGrain): GrainedMetricRef<TDatasetName, TMetricName, TSpec, TDataset>;
  contract(): MetricContract;
}

/** @deprecated Standalone metrics are removed with `@hypequery/datasets` 1.0. Put the calculation in the dataset's `measures` and query the dataset. See https://hypequery.com/docs/datasets/metrics#move-to-dataset-measures */
export type BaseMetricRef<
  TDatasetName extends string = string,
  TMetricName extends string = string,
  TDataset extends DatasetInstance<any, any, any, TDatasetName> = DefaultMetricDataset<TDatasetName>,
> = MetricRef<TDatasetName, TMetricName, AggregationSpec, TDataset>;

/** @deprecated Standalone metrics are removed with `@hypequery/datasets` 1.0. Put the calculation in the dataset's `measures` and query the dataset. See https://hypequery.com/docs/datasets/metrics#move-to-dataset-measures */
export type DerivedMetricRef<
  TDatasetName extends string = string,
  TMetricName extends string = string,
  TDataset extends DatasetInstance<any, any, any, TDatasetName> = DefaultMetricDataset<TDatasetName>,
> = MetricRef<TDatasetName, TMetricName, DerivedMetricSpec<TDatasetName>, TDataset>;

/** @deprecated Standalone metrics are removed with `@hypequery/datasets` 1.0. Put the calculation in the dataset's `measures` and query the dataset. See https://hypequery.com/docs/datasets/metrics#move-to-dataset-measures */
export interface GrainedMetricRef<
  TDatasetName extends string = string,
  TMetricName extends string = string,
  TSpec extends AggregationSpec | DerivedMetricSpec<TDatasetName> = AggregationSpec | DerivedMetricSpec<TDatasetName>,
  TDataset extends DatasetInstance<any, any, any, TDatasetName> = DefaultMetricDataset<TDatasetName>,
> {
  __type: 'grained_metric_ref';
  metric: MetricRef<TDatasetName, TMetricName, TSpec, TDataset>;
  grain: TimeGrain;
  contract(): MetricContract;
}

/** @deprecated Standalone metrics are removed with `@hypequery/datasets` 1.0. Put the calculation in the dataset's `measures` and query the dataset. See https://hypequery.com/docs/datasets/metrics#move-to-dataset-measures */
export type MetricHandle<
  TDatasetName extends string = string,
  TMetricName extends string = string,
  TSpec extends AggregationSpec | DerivedMetricSpec<TDatasetName> = AggregationSpec | DerivedMetricSpec<TDatasetName>,
  TDataset extends DatasetInstance<any, any, any, TDatasetName> = DefaultMetricDataset<TDatasetName>,
> = MetricRef<TDatasetName, TMetricName, TSpec, TDataset> | GrainedMetricRef<TDatasetName, TMetricName, TSpec, TDataset>;

export type TimeGrain = 'minute' | 'hour' | 'day' | 'week' | 'month' | 'quarter' | 'year';

/** @deprecated Standalone metrics are removed with `@hypequery/datasets` 1.0. Put the calculation in the dataset's `measures` and query the dataset. See https://hypequery.com/docs/datasets/metrics#move-to-dataset-measures */
export interface MetricContract {
  kind: 'metric' | 'derived_metric' | 'grained_metric';
  name: string;
  dataset: string;
  valueType: 'number';
  label?: string;
  description?: string;
  examples?: readonly string[];
  synonyms?: readonly string[];
  format?: string;
  unit?: string;
  currency?: string;
  sensitivity?: SemanticSensitivity;
  dimensions: string[];
  measures?: string[];
  filters: string[];
  grains: TimeGrain[];
  grain?: TimeGrain;
  requires?: string[];
  tenantScoped: boolean;
}

/**
 * A comparison of `field` with `value`, or a null check on `field`.
 *
 * `isNull` and `isNotNull` take no value (RFC 0023): a filter using one omits
 * `value`, and validation rejects one that sets it.
 */
export type MetricFilter<
  TField extends string = string,
  TValue = unknown,
  TOperator extends MetricFilterOperator = MetricFilterOperator,
> =
  | ([Exclude<TOperator, MetricNullCheckOperator>] extends [never] ? never : {
    field: TField;
    operator: Exclude<TOperator, MetricNullCheckOperator>;
    value: TValue;
  })
  | ([Extract<TOperator, MetricNullCheckOperator>] extends [never] ? never : {
    field: TField;
    operator: Extract<TOperator, MetricNullCheckOperator>;
    value?: undefined;
  });

/**
 * A nested caller filter group (RFC 0029). A query's `filters` list is an
 * implicit AND; a group combines its items with AND or OR, or negates one.
 */
export type DatasetFilterGroup<TFilter = MetricFilter> =
  | { and: readonly DatasetFilterNode<TFilter>[]; or?: never; not?: never }
  | { or: readonly DatasetFilterNode<TFilter>[]; and?: never; not?: never }
  | { not: DatasetFilterNode<TFilter>; and?: never; or?: never };

/** A comparison, or an `and` / `or` / `not` group of them (RFC 0029). */
export type DatasetFilterNode<TFilter = MetricFilter> = TFilter | DatasetFilterGroup<TFilter>;

/** Operators that compare a field with a value. */
export type MetricValueFilterOperator = 'eq' | 'neq' | 'gt' | 'gte' | 'lt' | 'lte' | 'in' | 'notIn' | 'between' | 'like'
  /**
   * A relative date range on a time axis, such as `'last 30 days'` (RFC 0029).
   * Query filters only; the client resolves it to `gte`/`lt` bounds in the
   * query timezone. Measure filters, segments and constraints refuse it.
   */
  | 'inDateRange';

/** Operators that test a field for NULL and take no value (RFC 0023). */
export type MetricNullCheckOperator = 'isNull' | 'isNotNull';

export type MetricFilterOperator = MetricValueFilterOperator | MetricNullCheckOperator;

/** Operators a `having` condition may apply to an aggregated measure value. */
export type DatasetHavingOperator = Exclude<MetricValueFilterOperator, 'like' | 'inDateRange'>;

/**
 * A condition on an aggregated measure value, applied after grouping (SQL
 * `HAVING` semantics). `measure` must be one of the query's selected measures;
 * values are numbers and are always bound as parameters.
 */
export type DatasetHavingCondition<TMeasure extends string = string> =
  | { measure: TMeasure; operator: 'eq' | 'neq' | 'gt' | 'gte' | 'lt' | 'lte'; value: number }
  | { measure: TMeasure; operator: 'between'; value: readonly [number, number] }
  | { measure: TMeasure; operator: 'in' | 'notIn'; value: readonly number[] };

export interface MetricOrderBy<TField extends string = string> {
  field: TField;
  direction: 'asc' | 'desc';
}

/** A named row filter declared on a dataset; see `DatasetConfig.segments`. */
export interface SegmentDefinition {
  /** Comparisons over the dataset's own dimensions, combined with AND. */
  filters: MetricFilter[];
  label?: string;
  description?: string;
}

/** @deprecated Standalone metrics are removed with `@hypequery/datasets` 1.0. Put the calculation in the dataset's `measures` and query the dataset. See https://hypequery.com/docs/datasets/metrics#move-to-dataset-measures */
export interface MetricQuery {
  dimensions?: string[];
  /** Comparisons and `and` / `or` / `not` groups, combined with AND. */
  filters?: DatasetFilterNode[];
  /** Segment names declared on the dataset, combined with `filters` by AND. */
  segments?: string[];
  orderBy?: MetricOrderBy[];
  limit?: number;
  offset?: number;
  by?: TimeGrain;
  /**
   * Time axis for `by` and for window and shift measures: the dataset's
   * `timeKey` or one of its `timeKeys`. Defaults to `timeKey`.
   */
  timeKey?: string;
  /** IANA timezone for buckets and local time-key bounds; overrides the client default. */
  timezone?: string;
}

export interface DatasetQuery {
  dimensions?: string[];
  measures?: string[];
  /** Comparisons and `and` / `or` / `not` groups, combined with AND. */
  filters?: DatasetFilterNode[];
  /**
   * Conditions on aggregated measure values, combined with AND and applied
   * after grouping. Each condition must reference a selected measure.
   */
  having?: DatasetHavingCondition[];
  /** Segment names declared on the dataset, combined with `filters` by AND. */
  segments?: string[];
  orderBy?: MetricOrderBy[];
  limit?: number;
  offset?: number;
  by?: TimeGrain;
  /**
   * Time axis for `by` and for window and shift measures: the dataset's
   * `timeKey` or one of its `timeKeys`. Defaults to `timeKey`.
   */
  timeKey?: string;
  /** IANA timezone for buckets and local time-key bounds; overrides the client default. */
  timezone?: string;
  /** Query-scoped calculations over published measures (RFC 0026). */
  calculations?: DatasetQueryCalculation[];
  /** Top-N per group: the first `n` rows of each `by` group in `orderBy` order (RFC 0026). */
  limitBy?: DatasetQueryLimitBy;
  /** Top-N of one dimension plus a remainder bucket (RFC 0026). */
  other?: DatasetQueryOtherBucket;
  /**
   * Return every `by` period of the query's bounded time range, empty ones
   * included (RFC 0029): count measures read 0 and the rest null, as in a
   * window query. Requires `by` and a top-level time range.
   */
  fill?: boolean;
}

export interface MetricResultMeta {
  timingMs?: number;
  sql?: string;
  tenant?: string;
  /** Number of rows returned in `data`. */
  rowCount?: number;
  /**
   * Offset pagination state. Present when the query specified a `limit`.
   * `hasMore` is derived by over-fetching one row, so it is exact without a
   * separate count query.
   */
  pagination?: {
    limit: number;
    offset: number;
    hasMore: boolean;
  };
  /**
   * Present when the dataset's `limits.maxResultSize` bounded a query that set
   * no limit of its own. Surfaced rather than applied silently: a caller must
   * be able to tell a bounded answer from a complete one, and `pagination`
   * then reports whether rows were actually left behind.
   *
   * A limit *above* the ceiling is rejected by query validation, so it never
   * reaches here.
   */
  resultLimit?: {
    /** The declared ceiling that supplied the limit. */
    maxResultSize: number;
    /** The limit actually executed. */
    applied: number;
  };
  /** Result-cache observability. Present when the call went through the cache. */
  cache?: SemanticCacheMetaInfo;
  /** The typed output columns a dataset query's calculations added (RFC 0026). */
  calculations?: DatasetCalculationColumn[];
  /** What the query cost the database. Present when `queryCost` is on. */
  cost?: QueryCost;
}

/**
 * What one dataset query cost the database, for finding the dataset, chart or
 * tenant behind an expensive workload.
 */
export interface QueryCost {
  /** The queried dataset's name. */
  dataset: string;
  tenant?: string;
  /**
   * True when this call ran no query of its own: the rows came from the
   * result cache, the query builder's cache, or an identical query already
   * running. The counters are
   * then absent, so adding costs up never counts a query twice.
   */
  cached: boolean;
  /** Statements run, including checks before the query itself. Absent with `backend`, which doesn't count them. */
  statements?: number;
  /** Rows read, summed over the statements. Absent when the database did not report it for each one. */
  readRows?: number;
  /** Uncompressed bytes read, summed the same way. */
  readBytes?: number;
  /** Server-side execution time, summed the same way. */
  elapsedMs?: number;
  /** The database's query ids, to look the statements up in its query log. */
  queryIds?: string[];
}

/**
 * `true` adds `meta.cost` to results. A function also receives each cost,
 * including those of background cache refreshes, which have no caller.
 */
export type QueryCostSetting = boolean | ((cost: QueryCost) => void);

export interface MetricResult<T = Record<string, unknown>> {
  data: T[];
  meta?: MetricResultMeta;
}

export interface DatasetQueryResult<T = Record<string, unknown>> {
  data: T[];
  meta?: MetricResultMeta;
}

/** What is known about a streamed result before its first batch arrives. */
export interface SemanticStreamMeta {
  sql: string;
  tenant?: string;
  /**
   * Present when the dataset's `limits.maxResultSize` bounded a query that set
   * no limit of its own, exactly as on `execute()`: a stream that stops at the
   * ceiling must be distinguishable from a complete one.
   */
  resultLimit?: MetricResultMeta['resultLimit'];
}

/**
 * A result streamed in batches of rows, in the same shape and wire types as
 * `execute()` returns. Streams never read or fill the result cache and report
 * no pagination.
 */
export interface SemanticStreamResult<T = Record<string, unknown>> {
  data: ReadableStream<T[]>;
  meta: SemanticStreamMeta;
}

/**
 * A result streamed as Arrow IPC stream bytes, for any Arrow reader
 * (`RecordBatchReader.from(data)` in `apache-arrow`) to decode or for passing
 * on unchanged. Columns keep the database's native types: measures are not
 * converted to strings as they are in rows, and wide integers and decimals
 * stay exact.
 */
export interface SemanticArrowStreamResult {
  data: ReadableStream<Uint8Array>;
  meta: SemanticStreamMeta;
}

export type SemanticTenantRuntime =
  | string
  | { id: string }
  | { in: string[] }
  | { scope: 'all' };

export interface SemanticExecutionRuntime {
  builderFactory?: QueryBuilderFactoryInput;
  tenant?: SemanticTenantRuntime;
  /**
   * RFC 0019 enforced constraints: comparisons on the queried dataset's
   * declared filters or one-hop relationship fields, ANDed with the caller's
   * filters. Resolve them from trusted context (the authenticated principal),
   * never from caller input. A constraint the dataset cannot enforce refuses
   * the call.
   */
  constraints?: MetricFilter[];
}

export interface ExecutionContext {
  runtime?: SemanticExecutionRuntime;
  /** Cancels the in-flight semantic query and its backing database request. */
  abortSignal?: AbortSignal;
  /**
   * Per-call result-cache controls. `false` bypasses the cache entirely;
   * `{ ttlMs }` opts this call into caching (or overrides the client default).
   */
  cache?: SemanticCacheRuntime | false;
  /** Overrides the client's `queryCost` for this call. */
  queryCost?: QueryCostSetting;
}

export interface SemanticFilterDefinition extends SemanticMetadata {
  __type: 'filter_definition';
  field: string;
  label?: string;
  description?: string;
  operators?: MetricFilter['operator'][];
}

export type SemanticFiltersDefinition = Record<string, SemanticFilterDefinition>;

export interface DatasetLimits {
  maxDimensions?: number;
  maxMeasures?: number;
  maxFilters?: number;
  /**
   * Ceiling on the rows one query may return. Enforced by the dataset client,
   * so it holds for direct library calls as well as HTTP endpoints; a query
   * that requests more is capped and says so in `meta.resultLimit`.
   */
  maxResultSize?: number;
  /**
   * Ceiling on the rows one stream (`stream()`, `streamArrow()`, or a
   * streaming serve endpoint) may return, in place of `maxResultSize`. Streams
   * keep memory flat, so an export can be allowed far more rows than a page or
   * an agent; this raises that ceiling for streams alone. Defaults to
   * `maxResultSize`, so streams get no more than pages unless the dataset says
   * so. Bounded streams report it in `meta.resultLimit.maxResultSize`. Not
   * yet part of deployment contracts, which refuse a dataset that sets it.
   */
  maxStreamRows?: number;
}

/**
 * Result-cache policy declared on the dataset itself.
 *
 * TTL is a property of the data, not of the call site: whether a result is
 * still-filling or already final is known by whoever defined the model, not by
 * a caller three packages away. A call may still shorten the window — pass a
 * smaller `ttlMs`, or bypass the cache entirely — but it can never extend one
 * past `maxTtlMs`.
 */
export interface DatasetCachePolicy {
  /** TTL applied when the caller and client supply none. */
  ttlMs?: number;
  /**
   * Ceiling on any caller- or client-supplied TTL, and on the
   * stale-while-revalidate window layered on top of it.
   */
  maxTtlMs?: number;
}

/** @deprecated Standalone metrics are removed with `@hypequery/datasets` 1.0. Put the calculation in the dataset's `measures` and query the dataset. See https://hypequery.com/docs/datasets/metrics#move-to-dataset-measures */
export interface BaseMetricConfig<
  TMeasures extends Record<string, MeasureDefinition> = Record<string, MeasureDefinition>,
> extends SemanticMetadata {
  measure: keyof TMeasures & string;
  label?: string;
  description?: string;
}

/** @deprecated Standalone metrics are removed with `@hypequery/datasets` 1.0. Put the calculation in the dataset's `measures` and query the dataset. See https://hypequery.com/docs/datasets/metrics#move-to-dataset-measures */
export interface DerivedMetricConfig<TDatasetName extends string = string> extends SemanticMetadata {
  uses: Record<string, BaseMetricRef<TDatasetName>>;
  formula: (inputs: Record<string, string>) => FormulaExpr;
  label?: string;
  description?: string;
}

/**
 * Declares that a dataset's rows are events (RFC 0027), so funnel and
 * retention operations can run on it. The event timestamp is `timeKey`.
 */
export interface DatasetEvents {
  /** The dimension identifying who acted, such as `userId` or `accountId`. */
  readonly entity: string;
  /** The dimension naming what happened, such as `eventName`. Optional. */
  readonly event?: string;
}

/**
 * A dataset source that is a query instead of a table (RFC 0028): one
 * read-only ClickHouse `SELECT`, read as a derived table named after the
 * dataset. Checked when the dataset is defined.
 *
 * @example
 * ```ts
 * source: {
 *   sql: 'SELECT tenant_id, user_id, ts FROM app.signups UNION ALL SELECT tenant_id, user_id, ts FROM app.events',
 *   dependencies: ['app.signups', 'app.events'],
 *   columns: { tenant_id: 'string', user_id: 'string', ts: 'timestamp' },
 * }
 * ```
 */
export interface DatasetSqlSource {
  /** One `SELECT` (or `WITH … SELECT`): no settings, table functions, comments, parameters or second statement. */
  sql: string;
  /**
   * The derived table's alias, which field SQL may qualify columns with
   * (`activity.step`). Defaults to the dataset name; publishing under another
   * name keeps it, so qualified field SQL stays valid.
   */
  alias?: string;
  /** Every table the SQL reads, as `table` or `database.table`, spelled as in the SQL. */
  dependencies: readonly string[];
  /** The derived table's columns: the only ones the dataset may reference. */
  columns: Readonly<Record<string, FieldType>>;
}

/** A SQL source as a dataset instance holds it: frozen, with what the checker found. */
export interface ResolvedDatasetSqlSource {
  readonly sql: string;
  readonly alias: string;
  readonly dependencies: readonly string[];
  readonly columns: Readonly<Record<string, FieldType>>;
  /** The SQL reads a table with `FINAL`, so queries pin the FINAL safety setting. */
  readonly readsFinal: boolean;
}

export interface DatasetConfig<
  TDimensions extends Record<string, DimensionDefinition> = Record<string, DimensionDefinition>,
  TMeasures extends Record<string, DatasetMeasureDefinition> = Record<string, MeasureDefinition>,
  TRelationships extends Record<string, RelationshipDefinition> = Record<string, never>,
  TSegments extends Record<string, SegmentDefinition> = Record<string, SegmentDefinition>,
  TFilters extends SemanticFiltersDefinition | undefined = SemanticFiltersDefinition,
  TTimeKey extends string | undefined = string | undefined,
  TTimeKeys extends readonly string[] = readonly string[],
> extends SemanticMetadata {
  /** A table (`orders`, `analytics.orders`), or a SQL source (RFC 0028). */
  source: string | DatasetSqlSource;
  /**
   * Read the source with ClickHouse `FINAL`, so queries see one row per
   * sorting key: the latest version in a ReplacingMergeTree (deleted keys
   * dropped when the engine has an `is_deleted` column) and collapsed rows in
   * a CollapsingMergeTree. Without it, row versions that have not been merged
   * yet are each counted. Applies to every query on this dataset, to its
   * relationship-key checks, and to joins that target it.
   *
   * @deprecated Use `rowResolution: { kind: 'final' }`, which means the same and
   * can also name the engine. `final: true` still works and is read as that.
   */
  final?: boolean;
  /**
   * Read the source with ClickHouse `FINAL` (RFC 0021), as code and as the
   * deployment contract carries it. `{ kind: 'final' }` reads `FINAL` only;
   * naming the engine also keeps only rows whose deletion column is 0, or whose
   * sign column is 1, after `FINAL`.
   */
  rowResolution?: RowResolution;
  description?: string;
  freshness?: DatasetFreshness;
  owner?: string;
  defaults?: DatasetDefaults;
  tenantKey?: string;
  /** The default time axis: what `by` buckets on when a query selects no `timeKey`. */
  timeKey?: TTimeKey;
  /**
   * Further time axes a query may select with `query.timeKey`, such as
   * `shipped_at` beside a `created_at` default. Each is a dimension name or a
   * column, like `timeKey`, and requires `timeKey` to be set. The selected
   * axis drives grains, window and shift measures, and their time-range
   * checks; `timeGrains` applies to every axis.
   */
  timeKeys?: TTimeKeys;
  /**
   * Restricts the time grains this dataset supports. Defaults to every grain
   * the planner can bucket on. Use it, for example, to refuse `minute` and
   * `hour` when `timeKey` is a `Date` column without a time of day.
   */
  timeGrains?: readonly TimeGrain[];
  dimensions: TDimensions;
  measures?: TMeasures & CheckedDatasetMeasures<TMeasures>;
  filters?: TFilters;
  relationships?: TRelationships;
  limits?: DatasetLimits;
  cache?: DatasetCachePolicy;
  /**
   * Named, author-defined row filters that a query selects by name (RFC 0015).
   * Each is an AND of comparisons over this dataset's own dimensions, and it
   * may use dimensions that are not exposed as filters.
   */
  segments?: TSegments;
  /** Rows are events: enables funnel and retention operations (RFC 0027). */
  events?: DatasetEvents;
}

export interface DatasetInstance<
  TDimensions extends Record<string, DimensionDefinition> = Record<string, DimensionDefinition>,
  TMeasures extends Record<string, DatasetMeasureDefinition> = Record<string, DatasetMeasureDefinition>,
  TRelationships extends Record<string, RelationshipDefinition> = Record<string, never>,
  TDatasetName extends string = string,
  TDerivedMeasures extends Record<string, DerivedMeasureDefinition> = Record<string, DerivedMeasureDefinition>,
  TSegments extends Record<string, SegmentDefinition> = Record<string, SegmentDefinition>,
  TFilters extends SemanticFiltersDefinition = SemanticFiltersDefinition,
  TTimeKey extends string | undefined = string | undefined,
  TTimeKeys extends string = string,
> {
  __type: 'dataset';
  name: TDatasetName;
  /**
   * The name queries qualify base columns with: the table, or for a SQL
   * source the dataset name, which aliases the derived table.
   */
  source: string;
  /** Set when the dataset reads a SQL source (RFC 0028) rather than a table. */
  sqlSource?: ResolvedDatasetSqlSource;
  /**
   * True whenever `rowResolution` is set.
   *
   * @deprecated Read `rowResolution` instead.
   */
  final?: boolean;
  /** How the source's rows are resolved; see `DatasetConfig.rowResolution`. */
  rowResolution?: RowResolution;
  description?: string;
  examples?: readonly string[];
  synonyms?: readonly string[];
  format?: string;
  unit?: string;
  currency?: string;
  freshness?: DatasetFreshness;
  owner?: string;
  sensitivity?: SemanticSensitivity;
  defaults?: DatasetDefaults;
  tenantKey?: string;
  timeKey?: TTimeKey;
  /** Alternate time axes, excluding `timeKey`; see `DatasetConfig.timeKeys`. */
  timeKeys?: readonly TTimeKeys[];
  timeGrains?: readonly TimeGrain[];
  dimensions: TDimensions;
  /** All declared measures: base aggregates, formulas, and time windows. */
  measures: TMeasures;
  /** @deprecated Use measures; derived definitions have __type: "derived_measure_definition". */
  derivedMeasures: TDerivedMeasures;
  filters: TFilters;
  relationships: TRelationships;
  limits?: DatasetLimits;
  cache?: DatasetCachePolicy;
  segments: TSegments;
  /** See `DatasetConfig.events`. */
  events?: DatasetEvents;
  /** @deprecated Standalone metrics are removed with `@hypequery/datasets` 1.0. Put the calculation in the dataset's `measures` and query the dataset. See https://hypequery.com/docs/datasets/metrics#move-to-dataset-measures */
  metric<TName extends string>(
    metricName: TName,
    metricConfig: BaseMetricConfig<BaseMeasures<TMeasures>>,
  ): BaseMetricRef<TDatasetName, TName, DatasetInstance<TDimensions, TMeasures, TRelationships, TDatasetName, TDerivedMeasures, TSegments, TFilters, TTimeKey, TTimeKeys>>;
  /** @deprecated Standalone metrics are removed with `@hypequery/datasets` 1.0. Put the calculation in the dataset's `measures` and query the dataset. See https://hypequery.com/docs/datasets/metrics#move-to-dataset-measures */
  metric<TName extends string>(
    metricName: TName,
    metricConfig: DerivedMetricConfig<TDatasetName>,
  ): DerivedMetricRef<TDatasetName, TName, DatasetInstance<TDimensions, TMeasures, TRelationships, TDatasetName, TDerivedMeasures, TSegments, TFilters, TTimeKey, TTimeKeys>>;
}

export interface DatasetRegistryInstance {
  register(ds: DatasetInstance): void;
  get(name: string): DatasetInstance | undefined;
  getAll(): DatasetInstance[];
  has(name: string): boolean;
}

export type AnyDatasetInstance = DatasetInstance<
  Record<string, DimensionDefinition>,
  Record<string, DatasetMeasureDefinition>,
  Record<string, RelationshipDefinition>,
  string
>;

type NonNeverStringKeys<T extends Record<string, unknown>> = {
  [K in keyof T]: [T[K]] extends [never] ? never : K;
}[keyof T] & string;

export type KnownStringKeys<T> = {
  [K in keyof T]: string extends K ? never : K extends string ? K : never;
}[keyof T];

type KnownStringKeysOrFallback<T extends Record<string, unknown>> =
  [KnownStringKeys<T>] extends [never]
    ? NonNeverStringKeys<T>
    : KnownStringKeys<T> & NonNeverStringKeys<T>;

type NonSqlDimensionNames<TDimensions extends Record<string, DimensionDefinition>> = {
  [TName in KnownStringKeysOrFallback<TDimensions>]:
    TDimensions[TName] extends { sql: string } ? never : TName;
}[KnownStringKeysOrFallback<TDimensions>];

type QueryableRelationshipDimensionNames<
  TRelationships extends Record<string, RelationshipDefinition>,
> = {
  [TRelationshipName in KnownStringKeys<TRelationships>]:
    TRelationships[TRelationshipName] extends RelationshipDefinition<
      infer TTarget,
      infer TKind
    >
      ? TKind extends 'hasMany'
        ? never
        : TTarget extends DatasetInstance<infer TDimensions, any, any, any>
          ? `${TRelationshipName}.${NonSqlDimensionNames<TDimensions>}`
          : never
      : never;
}[KnownStringKeys<TRelationships>];

type DatasetDimensionDefinitionByName<
  TDataset extends DatasetInstance<any, any, any, any>,
  TName extends string,
> = TName extends keyof TDataset['dimensions']
  ? TDataset['dimensions'][TName]
  : TName extends `${infer TRelationshipName}.${infer TDimensionName}`
    ? TRelationshipName extends keyof TDataset['relationships']
      ? TDataset['relationships'][TRelationshipName] extends RelationshipDefinition<
          infer TTarget,
          infer TKind
        >
        ? TKind extends 'hasMany'
          ? never
          : TTarget extends DatasetInstance<infer TDimensions, any, any, any>
            ? TDimensionName extends keyof TDimensions
              ? TDimensions[TDimensionName]
              : never
            : never
        : never
      : never
    : never;

// ---------------------------------------------------------------------------
// Typed query / result helpers for client codegen and React hooks
//
// These constrain a query's dimension/measure/orderBy fields to the names a
// dataset or metric actually declares, and describe a best-effort typed result
// row. Filter fields and operators follow the dataset's normalized allowlist,
// including the allowlists of queryable one-hop relationship targets.
//
// Measure and metric values are `string | null`, not `number`: semantic query
// execution normalizes every non-null aggregate to a string while preserving
// SQL NULL.
// ---------------------------------------------------------------------------

/** Dimension names declared by a dataset. */
export type DatasetDimensionNames<TDataset extends DatasetInstance<any, any, any, any>> =
  | KnownStringKeysOrFallback<TDataset['dimensions']>
  | QueryableRelationshipDimensionNames<TDataset['relationships']>;

/** Dimension definitions addressable by a one-hop dataset query. */
export type DatasetQueryableDimensions<TDataset extends DatasetInstance<any, any, any, any>> = {
  [TName in DatasetDimensionNames<TDataset>]: DatasetDimensionDefinitionByName<TDataset, TName>;
};

/** Backwards-compatible alias for all queryable dataset dimension names. */
export type DatasetFieldNames<TDataset extends DatasetInstance<any, any, any, any>> =
  DatasetDimensionNames<TDataset>;

/** Measure names declared by a dataset. */
export type DatasetMeasureNames<TDataset extends DatasetInstance<any, any, any, any>> =
  | KnownStringKeysOrFallback<TDataset['measures']>
  | KnownStringKeys<TDataset['derivedMeasures']>
  | QueryableRelationshipMeasureNames<TDataset['relationships']>;

/** Measure definitions addressable by a one-hop dataset query. */
export type DatasetQueryableMeasures<TDataset extends DatasetInstance<any, any, any, any>> = {
  [K in DatasetMeasureNames<TDataset>]: K extends keyof TDataset['measures']
    ? TDataset['measures'][K] : RelationshipMeasureDefinition<TDataset, K>;
};

/** Segment names declared by a dataset. */
export type DatasetSegmentNames<TDataset extends DatasetInstance<any, any, any, any>> =
  keyof TDataset['segments'] & string;

/**
 * Time axes a query may select with `timeKey`: the dataset's `timeKey` and its
 * `timeKeys`. `never` when the dataset declares no time axis.
 */
export type DatasetTimeKeyNames<TDataset extends DatasetInstance<any, any, any, any>> =
  | Exclude<TDataset['timeKey'], undefined>
  | (NonNullable<TDataset['timeKeys']> extends readonly (infer TKey)[] ? TKey & string : never);

/**
 * Fields a result can be ordered by. This is the selection-independent superset
 * (every dimension + measure, plus the synthetic `period` column for grained
 * queries); the runtime validator additionally requires the field to be selected.
 */
export type DatasetOrderableNames<TDataset extends DatasetInstance<any, any, any, any>> =
  | DatasetDimensionNames<TDataset>
  | DatasetMeasureNames<TDataset>
  | 'period';

/** A dataset query whose fields are constrained to the dataset's contract. */
export interface DatasetQueryFor<TDataset extends DatasetInstance<any, any, any, any>> {
  dimensions?: readonly DatasetDimensionNames<TDataset>[];
  measures?: readonly DatasetMeasureNames<TDataset>[];
  filters?: readonly DatasetFilterNode<DatasetFilterFor<TDataset>>[];
  /**
   * Conditions on aggregated measure values, applied after grouping. Each
   * condition must reference a measure selected by this query.
   */
  having?: readonly DatasetHavingFor<TDataset>[];
  /** Segment names declared on the dataset. */
  segments?: readonly DatasetSegmentNames<TDataset>[];
  orderBy?: readonly MetricOrderBy<DatasetOrderableNames<TDataset>>[];
  limit?: number;
  offset?: number;
  by?: TimeGrain;
  /**
   * Time axis for `by` and for window and shift measures: the dataset's
   * `timeKey` or one of its `timeKeys`. Defaults to `timeKey`.
   */
  timeKey?: DatasetTimeKeyNames<TDataset>;
  /** IANA timezone for buckets and local time-key bounds; overrides the client default. */
  timezone?: string;
  /** Return every `by` period of the bounded time range (RFC 0029). */
  fill?: boolean;
  includeMeta?: boolean;
}

/** A `having` condition constrained to the dataset's measure names. */
export type DatasetHavingFor<TDataset extends DatasetInstance<any, any, any, any>> =
  DatasetHavingCondition<DatasetMeasureNames<TDataset>>;

type SelectedDimensions<
  TDataset extends DatasetInstance<any, any, any, any>,
  TQuery,
> = TQuery extends { dimensions: readonly (infer TName)[] }
  ? Extract<TName, DatasetDimensionNames<TDataset>>
  : never;

type SelectedDatasetMeasures<
  TDataset extends DatasetInstance<any, any, any, any>,
  TQuery,
> = TQuery extends { measures: readonly (infer TName)[] }
  ? Extract<TName, DatasetMeasureNames<TDataset>>
  : KnownStringKeysOrFallback<BaseMeasures<TDataset['measures']>>;

// The bucket of a NULL time-key value is null.
type PeriodSelection<TQuery> = TQuery extends { by: TimeGrain }
  ? { period?: string | null }
  : {};

/** A broad typed result row for a dataset, independent of projection. */
export type DatasetRow<TDataset extends DatasetInstance<any, any, any, any>> =
  & { [K in DatasetDimensionNames<TDataset>]?: DimensionResultValue<DatasetQueryableDimensions<TDataset>[K]> }
  & { [K in DatasetMeasureNames<TDataset>]?: string | null }
  & { period?: string | null };

/** A projection-aware typed result row for a dataset query. */
export type DatasetRowFor<
  TDataset extends DatasetInstance<any, any, any, any>,
  TQuery = DatasetQueryFor<TDataset>,
> =
  & { [K in SelectedDimensions<TDataset, TQuery>]?: DimensionResultValue<DatasetQueryableDimensions<TDataset>[K]> }
  & { [K in SelectedDatasetMeasures<TDataset, TQuery>]?: string | null }
  & PeriodSelection<TQuery>;

export interface DatasetQueryResultFor<
  TDataset extends DatasetInstance<any, any, any, any>,
  TQuery = DatasetQueryFor<TDataset>,
> {
  data: DatasetRowFor<TDataset, TQuery>[];
  meta?: MetricResultMeta;
}

/**
 * A metric query whose fields are constrained to the metric's dataset + value column.
 *
 * @deprecated Standalone metrics are removed with `@hypequery/datasets` 1.0. Put the calculation in the dataset's `measures` and query the dataset. See https://hypequery.com/docs/datasets/metrics#move-to-dataset-measures
 */
export interface MetricQueryFor<
  TDataset extends DatasetInstance<any, any, any, any>,
  TMetricName extends string,
> {
  dimensions?: readonly DatasetDimensionNames<TDataset>[];
  filters?: readonly DatasetFilterNode<DatasetFilterFor<TDataset>>[];
  /** Segment names declared on the dataset. */
  segments?: readonly DatasetSegmentNames<TDataset>[];
  orderBy?: readonly MetricOrderBy<DatasetDimensionNames<TDataset> | TMetricName | 'period'>[];
  limit?: number;
  offset?: number;
  by?: TimeGrain;
  /**
   * Time axis for `by` and for window and shift measures: the dataset's
   * `timeKey` or one of its `timeKeys`. Defaults to `timeKey`.
   */
  timeKey?: DatasetTimeKeyNames<TDataset>;
  /** IANA timezone for buckets and local time-key bounds; overrides the client default. */
  timezone?: string;
  includeMeta?: boolean;
}

/**
 * A best-effort typed result row for a metric query (dimensions + the metric value).
 *
 * @deprecated Standalone metrics are removed with `@hypequery/datasets` 1.0. Put the calculation in the dataset's `measures` and query the dataset. See https://hypequery.com/docs/datasets/metrics#move-to-dataset-measures
 */
export type MetricRow<
  TDataset extends DatasetInstance<any, any, any, any>,
  TMetricName extends string,
> =
  & { [K in DatasetDimensionNames<TDataset>]?: DimensionResultValue<DatasetQueryableDimensions<TDataset>[K]> }
  & { [K in TMetricName]?: string | null }
  & { period?: string | null };

/**
 * A projection-aware typed result row for a metric query.
 *
 * @deprecated Standalone metrics are removed with `@hypequery/datasets` 1.0. Put the calculation in the dataset's `measures` and query the dataset. See https://hypequery.com/docs/datasets/metrics#move-to-dataset-measures
 */
export type MetricRowFor<
  TDataset extends DatasetInstance<any, any, any, any>,
  TMetricName extends string,
  TQuery = MetricQueryFor<TDataset, TMetricName>,
> =
  & { [K in SelectedDimensions<TDataset, TQuery>]?: DimensionResultValue<DatasetQueryableDimensions<TDataset>[K]> }
  & { [K in TMetricName]?: string | null }
  & PeriodSelection<TQuery>;

/** @deprecated Standalone metrics are removed with `@hypequery/datasets` 1.0. Put the calculation in the dataset's `measures` and query the dataset. See https://hypequery.com/docs/datasets/metrics#move-to-dataset-measures */
export interface MetricResultFor<
  TDataset extends DatasetInstance<any, any, any, any>,
  TMetricName extends string,
  TQuery = MetricQueryFor<TDataset, TMetricName>,
> {
  data: MetricRowFor<TDataset, TMetricName, TQuery>[];
  meta?: MetricResultMeta;
}

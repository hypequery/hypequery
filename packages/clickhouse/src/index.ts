export { createQueryBuilder, QueryBuilder } from './core/query-builder.js';
export { InsertBuilder } from './core/insert-builder.js';
export type { InsertExecuteOptions, InsertQB } from './core/insert-builder.js';
export { buildJsonEachRowInsert } from './core/features/insert-executor.js';
export type { JsonEachRowInsertOptions } from './core/features/insert-executor.js';
export { ClickHouseConnection } from './core/connection.js';
export { JoinRelationships } from './core/join-relationships.js';
export { createClickHouseAdapter, ClickHouseAdapter } from './core/adapters/clickhouse-adapter.js';
export { ClickHouseDialect } from './core/dialects/clickhouse-dialect.js';
export type {
  CommandResultSummary,
  DatabaseAdapter,
  InsertExecutionOptions,
  InsertResultSummary,
  QueryExecutionOptions,
  QueryStatistics
} from './core/adapters/database-adapter.js';

// Compiled statements: SQL with typed {name:Type} placeholders, values sent separately.
export {
  COMPILED_STATEMENT_VERSION,
  isCompiledStatement,
} from './core/compiled/compiled-statement.js';
export type {
  CompiledOperation,
  CompiledParameter,
  CompiledStatement,
} from './core/compiled/compiled-statement.js';
export { compiled, param } from './core/compiled/template.js';
export type { TypedParameter } from './core/compiled/template.js';
export { toCompiledStatement } from './core/compiled/from-positional.js';
export type { ToCompiledStatementOptions } from './core/compiled/from-positional.js';
export { HypequeryError } from './core/errors/hypequery-error.js';
export type { HypequeryErrorCode } from './core/errors/hypequery-error.js';
export { FULL_SCAN_WARNING_CODE } from './core/utils/full-scan.js';
export { MISSING_FINAL_WARNING_CODE } from './core/utils/missing-final.js';
export type { TableMetadata, TableMetadataMap } from './types/table-metadata.js';
export { DEFAULT_ALLOWED_SETTINGS, SETTINGS_POLICY_WARNING_CODE } from './core/utils/settings-policy.js';
export type { SettingsPolicy } from './core/utils/settings-policy.js';
export { IDENTIFIER_POLICY_WARNING_CODE, isValidIdentifier } from './core/utils/identifier-policy.js';
export type { IdentifierKind, IdentifierPolicy } from './core/utils/identifier-policy.js';
export { redactStatement } from './core/compiled/redact.js';
export { isPlainIdentifier, isPlainIdentifierPath, quoteIdentifier } from './core/utils/identifiers.js';
export type { SqlDialect } from './core/dialects/sql-dialect.js';

// Re-export types for convenience
export type {
  ClickHouseConfig,
  ClickHouseAdapterConfig,
  ClickHouseAdapterOptions,
  ClickHouseClientConfig,
  CreateQueryBuilderConfig,
  ExecuteOptions,
  IntegerJsonEncoding,
  ArrowCompression,
  ParameterBinding,
  StreamOptions
} from './core/query-builder.js';
export { isClientConfig } from './core/query-builder.js';

// SQL rendering used by the built-in adapter in client-binding mode; exported so
// third-party DatabaseAdapter implementations (e.g. embedded engines) reproduce
// identical ?-param rendering. Deprecated: prefer toCompiledStatement().
export { substituteParameters, escapeValue } from './core/utils.js';

export type {
  CacheOptions,
  CacheConfig,
  CacheProvider,
  CacheEntry,
  CacheStatus
} from './core/cache/types.js';
export { CacheController } from './core/cache/controller.js';
export { MemoryCacheProvider } from './core/cache/providers/memory-lru.js';
export { MemoryCacheProvider as MemoryLRUCacheProvider } from './core/cache/providers/memory-lru.js';
export { NoopCacheProvider } from './core/cache/providers/noop.js';

// Re-export schema helpers + query utility types
export type {
  ColumnType,
  TableColumn,
  TableSchema,
  TableRecord,
  DatabaseSchema,
  InferColumnType,
} from './types/schema.js';
export type {
  ColumnDefaultKind,
  ColumnDefaults,
  InsertRow,
  InsertRowForColumns,
  InsertValue,
  InsertJsonValue,
} from './types/insert.js';
export type {
  OrderDirection,
  QueryConfig,
  AggregationType,
  RawCteBody
} from './types/base.js';
export type { ClickHouseSettings } from './types/clickhouse-settings.js';
export { CteScope } from './core/cte-scope.js';
export type { CteScopeDeps } from './core/cte-scope.js';
export type { CteBody } from './core/features/analytics.js';

// Re-export filter types
export type {
  FilterOperator,
  OperatorValueMap,
  FilterConditionInput
} from './types/filters.js';

export type { JoinPath, JoinPathOptions } from './core/join-relationships.js';
export { CrossFilter } from './core/cross-filter.js';
export type { QueryEvent, QueryEventHandler } from './core/utils/query-events.js';
export { logger } from './core/utils/logger.js';

// Re-export SQL expression utilities
export {
  raw,
  rawAs,
  selectExpr,
  toDateTime,
  formatDateTime,
  toStartOfInterval,
  toStartOfMinute,
  toStartOfHour,
  toStartOfDay,
  toStartOfWeek,
  toStartOfMonth,
  toStartOfQuarter,
  toStartOfYear,
  datePart
} from './core/utils/sql-expressions.js';

// Re-export SQL expression types
export type {
  SqlExpression,
  FormatDateTimeOptions,
  AliasedExpression
} from './core/utils/sql-expressions.js';

// Predicate expression types
export type {
  PredicateExpression,
  PredicateLiteral,
  PredicateBuilder,
  PredicateArg
} from './core/utils/predicate-builder.js';

// CLI utilities
export { generateTypes } from './cli/index.js';

// =============================================================================
// DATASET API (Phase 1)
// =============================================================================

// SQL tagged template
export { sql, isSQLExpression, toSQLString } from './dataset/sql-tag.js';
export type { SQLExpression } from './dataset/sql-tag.js';

// Dimension and metric helpers
export { dimension, metric } from './dataset/helpers.js';
export type { DimensionOptions, MetricOptions } from './dataset/helpers.js';

// Dataset types
export type {
  // Dimension types
  DimensionType,
  SimpleDimension,
  DimensionDefinition,
  Dimension,
  DimensionsMap,

  // Metric types
  MetricAggregationType,
  MetricFormat,
  MetricDefinition,
  MetricsMap,

  // Dataset types
  DatasetDefinition,
  DatasetsMap,
  TenantConfig,
  DatasetLimits,

  // Filter types
  DateRangeValue,
  FilterValue,
  FilterDefinition,
  Filters,

  // Order types
  SortDirection,
  OrderByDimension,
  OrderByMetric,
  OrderBy,

  // Query types
  DatasetQuery,
  QueryContext,
  QueryResultMetadata,
  QueryResult,

  // Type inference
  InferDimensionType,
  InferMetricType,
  InferQueryRowType,
  InferQueryResult,

  // Introspection types
  IntrospectedDimension,
  IntrospectedMetric,
  IntrospectedDataset,
} from './dataset/types.js';

// Dataset definition utilities
export {
  validateDatasetDefinition,
  validateDatasets,
  normalizeDimension,
  normalizeDimensions,
  inferDimensionType,
  getDimensionSQL,
  getMetricSQL,
  getDataset,
  listDatasets,
  hasDataset,
  getDimensionNames,
  getMetricNames,
  hasDimension,
  hasMetric,
  getDimension,
  getMetric,
} from './dataset/definition.js';

// Dataset introspection
export {
  introspectDimension,
  introspectMetric,
  getDatasetSchema,
  getAllDatasetSchemas,
  summarizeDataset,
  datasetsToJSON,
  summarizeAllDatasets,
} from './dataset/introspection.js';

export type { JoinKeyPair, JoinKeyPairs } from './core/types/builder-state.js';

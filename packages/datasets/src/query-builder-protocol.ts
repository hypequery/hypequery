/**
 * Duck-typed protocol interfaces for query builders.
 *
 * These interfaces define the minimal contract that a query builder must satisfy
 * to work with the semantic dataset client. The @hypequery/clickhouse `createQueryBuilder`
 * return value satisfies `QueryBuilderFactoryLike` structurally — no explicit
 * `implements` is needed.
 *
 * This keeps @hypequery/serve DB-agnostic while enabling first-class builder usage.
 */

import type { DatasetSqlDialect } from './dataset-sql-dialect.js';

/** What the database did to answer one statement. */
export interface StatementStatistics {
  readRows: number;
  readBytes: number;
  /** Server-side execution time, when the database reports it. */
  elapsedMs?: number;
  /** The database's identifier for the statement. */
  queryId?: string;
}

/** Options for a statement that returns all its rows at once. */
export interface StatementOptions {
  abortSignal?: AbortSignal;
  /** Called once with the statement's statistics, by factories that have them. */
  onStatistics?: (statistics: StatementStatistics) => void;
  /**
   * Called when the rows come from the factory's own cache, so no statement
   * was sent for this call. Statistics that follow are a background refresh's.
   */
  onCached?: () => void;
}

/**
 * A chainable query builder instance (what `.table(name)` returns).
 *
 * Aliases and column arguments the datasets planner passes are SQL text as
 * the datasets dialect spells it: generated output aliases arrive already
 * quoted (for example `` `revenue` ``). Insert them verbatim; do not quote
 * them again.
 */
export interface QueryBuilderLike {
  select(columns: string[] | string): QueryBuilderLike;

  // Aggregations
  sum(column: string, alias?: string): QueryBuilderLike;
  count(column: string, alias?: string): QueryBuilderLike;
  countDistinct(column: string, alias?: string): QueryBuilderLike;
  avg(column: string, alias?: string): QueryBuilderLike;
  min(column: string, alias?: string): QueryBuilderLike;
  max(column: string, alias?: string): QueryBuilderLike;

  // Analytical aggregations
  /** Value of `column` on the row where `argColumn` is greatest. */
  argMax?(column: string, argColumn: string, alias?: string): QueryBuilderLike;
  /** Value of `column` on the row where `argColumn` is smallest. */
  argMin?(column: string, argColumn: string, alias?: string): QueryBuilderLike;
  /** Approximate percentile of `column` at `level` in [0, 1]. */
  quantile?(column: string, level: number, alias?: string): QueryBuilderLike;
  /** Sample standard deviation of `column`. */
  stddev?(column: string, alias?: string): QueryBuilderLike;
  /** Sample variance of `column`. */
  variance?(column: string, alias?: string): QueryBuilderLike;
  /** Estimated number of distinct non-NULL values of `column`. */
  approxCountDistinct?(column: string, alias?: string): QueryBuilderLike;
  /**
   * Finalize the aggregate states in `column` with `stateFunction`'s `-Merge`
   * combinator (ClickHouse `uniqMerge(users)`). `stateFunction` is one of the
   * datasets allowlist. `@hypequery/clickhouse` implements it from the release
   * that adds `mergeState`.
   */
  mergeState?(stateFunction: string, column: string, alias?: string): QueryBuilderLike;

  // Filtering
  where(column: string, operator: string, value: unknown): QueryBuilderLike;
  /**
   * Optional: like `where`, with each bound value's placeholder passed
   * through `convert` and the result inserted verbatim in its place. Lets
   * the datasets planner compare a bare (indexable) column with a converted
   * value. Used only with datasets dialects that define `queryTimeValue`.
   */
  whereConverted?(column: string, operator: string, value: unknown, convert: (placeholder: string) => string): QueryBuilderLike;

  /**
   * Optional: OR-combine and parenthesize caller filters (RFC 0029). Needed
   * only for queries whose filters hold an `or` or `not` group; such a query
   * on a builder without all three is refused rather than flattened.
   * `@hypequery/clickhouse`'s builder has them. A group callback receives a
   * builder for the group and returns the builder its calls produced.
   */
  orWhere?(column: string, operator: string, value: unknown): QueryBuilderLike;
  whereGroup?(callback: (builder: QueryBuilderLike) => QueryBuilderLike | void): QueryBuilderLike;
  orWhereGroup?(callback: (builder: QueryBuilderLike) => QueryBuilderLike | void): QueryBuilderLike;

  /**
   * Optional: read the table source with ClickHouse `FINAL`. Needed only for
   * datasets that declare `rowResolution`; querying one through a builder without
   * it is refused rather than run without `FINAL`, which would count every
   * unmerged row version.
   */
  final?(): QueryBuilderLike;
  /** Query-level ClickHouse settings, sent with the query. */
  settings?(opts: Record<string, string | number | boolean>): QueryBuilderLike;

  // Joins. Relationship traversal uses `leftAnyJoin`; `leftJoin` stays part
  // of the protocol for builder compatibility.
  leftJoin(
    table: string,
    leftColumn: string,
    rightColumn: string,
    alias?: string,
    on?: QueryBuilderJoinCondition | QueryBuilderJoinCondition[],
  ): QueryBuilderLike;

  /**
   * Single-match LEFT JOIN (ClickHouse `LEFT ANY JOIN`). Required to query
   * relationship-qualified fields: duplicate target join keys cannot fan out
   * aggregates. A builder without it can still run every query that does not
   * traverse a relationship; one that does is rejected with a clear error
   * instead of falling back to `leftJoin`.
   *
   * Composite relationships use the key-pair form, ANDing every
   * `[leftColumn, rightColumn]` equality (`@hypequery/clickhouse` >= 2.13.0).
   * A builder must implement both overloads before composite relationships
   * are used with it: the call cannot be told apart from a single-key-only
   * implementation, which would receive the key pairs as a column name.
   */
  leftAnyJoin?(
    table: string,
    leftColumn: string,
    rightColumn: string,
    alias?: string,
    on?: QueryBuilderJoinCondition | QueryBuilderJoinCondition[],
  ): QueryBuilderLike;
  leftAnyJoin?(
    table: string,
    keys: readonly [readonly [string, string], ...(readonly [string, string])[]],
    alias?: string,
    on?: QueryBuilderJoinCondition | QueryBuilderJoinCondition[],
  ): QueryBuilderLike;

  // Grouping
  groupBy(columns: string | string[]): QueryBuilderLike;

  // Ordering / pagination
  orderBy(column: string, direction?: 'ASC' | 'DESC'): QueryBuilderLike;
  limit(count: number): QueryBuilderLike;
  offset(count: number): QueryBuilderLike;

  // Terminal operations
  toSQLWithParams(): { sql: string; parameters: unknown[] };
  /**
   * Optional: compile with each bound value written through `placeholder`,
   * called once per value in SQL order, its result inserted verbatim. Lets
   * the datasets planner own placeholder spelling and numbering when it
   * embeds this statement in a larger one. Required on datasets dialects that
   * number placeholders (such as Postgres `$n`) and only called there:
   * positional `?` dialects keep using `toSQLWithParams`, unchanged.
   * `@hypequery/clickhouse` implements it from 2.14.0.
   */
  toSQLWithPlaceholders?(placeholder: (value: unknown) => string): string;
  execute<T = Record<string, unknown>>(options?: StatementOptions): Promise<T[]>;
  /**
   * Optional: stream the rows in batches. Required by the dataset client's
   * `stream()`; `@hypequery/clickhouse` implements it.
   */
  stream?<T = Record<string, unknown>>(options?: { abortSignal?: AbortSignal }): Promise<ReadableStream<T[]>>;
  /**
   * Optional: stream the result as Arrow IPC stream bytes. Required by the
   * dataset client's `streamArrow()`; `@hypequery/clickhouse` implements it
   * from 2.15.0.
   */
  streamArrow?(options?: { abortSignal?: AbortSignal }): Promise<ReadableStream<Uint8Array>>;
}

export interface QueryBuilderJoinCondition {
  column: string;
  operator: string;
  value: unknown;
}

/**
 * Runs the SQL the datasets planner writes around a builder: positional `?`
 * placeholders (or the dialect's own) with their values beside it. The factory
 * decides how the values reach the database.
 */
export interface DatasetStatementRunner {
  query<T = Record<string, unknown>>(
    sql: string,
    params?: unknown[],
    options?: StatementOptions,
  ): Promise<T[]>;
  /** Required by the dataset client's `stream()` for plans that run raw SQL. */
  stream?<T = Record<string, unknown>>(
    sql: string,
    params?: unknown[],
    options?: { abortSignal?: AbortSignal },
  ): Promise<ReadableStream<T[]>>;
  /** Required by `streamArrow()` for the same plans. The SQL has no `FORMAT` clause. */
  streamArrow?(
    sql: string,
    params?: unknown[],
    options?: { abortSignal?: AbortSignal },
  ): Promise<ReadableStream<Uint8Array>>;
}

/** A query builder factory (what `createQueryBuilder(config)` returns). */
export interface QueryBuilderFactoryLike {
  /** Advanced datasets rendering hook. Omission preserves legacy ClickHouse SQL. */
  readonly datasetSqlDialect?: DatasetSqlDialect;
  /**
   * Optional: runs planner-written SQL on a factory without `rawQuery`,
   * `rawStream` and `rawArrowStream`. `@hypequery/clickhouse` provides it from
   * 2.18.0, and drops the `raw*` methods in 3.0.
   */
  readonly datasetStatements?: DatasetStatementRunner;
  /**
   * Optional: used instead of `table()` for the queries datasets plans, by a
   * factory whose `table()` rejects SQL expressions passed as column names.
   */
  readonly datasetTable?: ((name: string) => QueryBuilderLike) | undefined;
  table(name: string): QueryBuilderLike;
  rawQuery<T = Record<string, unknown>>(
    sql: string,
    params?: unknown[],
    options?: StatementOptions,
  ): Promise<T[]>;
  /**
   * Optional: stream a raw statement's rows in batches. Required by the
   * dataset client's `stream()` for plans that run raw SQL;
   * `@hypequery/clickhouse` implements it from 2.15.0.
   */
  rawStream?<T = Record<string, unknown>>(
    sql: string,
    params?: unknown[],
    options?: { abortSignal?: AbortSignal },
  ): Promise<ReadableStream<T[]>>;
  /**
   * Optional: stream a raw statement's result as Arrow IPC stream bytes. The
   * statement carries no `FORMAT` clause. Required by the dataset client's
   * `streamArrow()` for plans that run raw SQL; `@hypequery/clickhouse`
   * implements it from 2.15.0.
   */
  rawArrowStream?(
    sql: string,
    params?: unknown[],
    options?: { abortSignal?: AbortSignal },
  ): Promise<ReadableStream<Uint8Array>>;
}

/**
 * Acceptance shape for query builder factories at public entry points.
 *
 * Schema-typed builders (e.g. `createQueryBuilder<Schema>` from
 * `@hypequery/clickhouse`) narrow column parameters to literal unions, type
 * `execute()` rows concretely, and overload `where`, so they cannot
 * structurally satisfy `QueryBuilderFactoryLike` even though they honor its
 * runtime contract. This looser shape admits both protocol-shaped and
 * schema-typed builders; entry points adapt with `toQueryBuilderFactory`.
 */
export interface QueryBuilderFactoryCompatible {
  readonly datasetSqlDialect?: DatasetSqlDialect;
  table(name: never): unknown;
  readonly datasetTable?: ((name: never) => unknown) | undefined;
  readonly datasetStatements?: DatasetStatementRunner;
  /** Needed only when the factory has no `datasetStatements`. */
  rawQuery?(sql: string, params?: never): Promise<unknown>;
}

/** Any query builder factory accepted by public entry points. */
export type QueryBuilderFactoryInput =
  | QueryBuilderFactoryLike
  | QueryBuilderFactoryCompatible;

/**
 * Adapts an accepted factory to the internal `QueryBuilderFactoryLike` call
 * contract. Safe because the semantic layer only calls protocol methods with
 * plain strings, which schema-typed builders handle at runtime.
 */
export function toQueryBuilderFactory(
  factory: QueryBuilderFactoryInput,
): QueryBuilderFactoryLike {
  return factory as QueryBuilderFactoryLike;
}

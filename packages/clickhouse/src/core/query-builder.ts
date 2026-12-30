import type { DatabaseAdapter, QueryExecutionOptions, QueryStatistics } from './adapters/database-adapter.js';
import { createClickHouseAdapter } from './adapters/clickhouse-adapter.js';
import { ClickHouseDialect } from './dialects/clickhouse-dialect.js';
import type { SqlDialect } from './dialects/sql-dialect.js';
import { CrossFilter } from './cross-filter.js';
import {
  FilterOperator,
  OperatorValueMap,
  OrderDirection,
  JoinType,
  type JoinConditionInput,
  type RawCteBody,
  type SelectQueryNode,
  type SourceNode,
} from '../types/index.js';
import { AnySchema, ColumnType } from '../types/schema.js';
import { AggregationFeature } from './features/aggregations.js';
import { JoinFeature } from './features/joins.js';
import { FilteringFeature } from './features/filtering.js';
import { AnalyticsFeature, type CteBody } from './features/analytics.js';
import { ExecutorFeature } from './features/executor.js';
import { QueryModifiersFeature } from './features/query-modifiers.js';
import { FilterValidator } from './validators/filter-validator.js';
import { JoinRelationships, JoinPathOptions, type JoinPath, type ValidJoinPathChain } from './join-relationships.js';
import { SqlExpression } from './utils/sql-expressions.js';
import {
  PredicateBuilder,
  PredicateExpression,
  createPredicateBuilder,
} from './utils/predicate-builder.js';
import { CrossFilteringFeature } from './features/cross-filtering.js';
import { CteScope } from './cte-scope.js';
import {
  cloneSelectQueryNode,
  createSelectQueryNode,
  type QueryNodeTransform,
  transformSelectQueryNode,
} from './query-node.js';
import type { BaseClickHouseClientConfigOptions } from '@clickhouse/client';
import type { ClickHouseSettings } from '../types/clickhouse-settings.js';
import type { ClickHouseClient as NodeClickHouseClient } from '@clickhouse/client';
import type { ClickHouseClient as WebClickHouseClient } from '@clickhouse/client-web';
import type { SettingsPolicy } from './utils/settings-policy.js';
import type { CompiledStatement } from './compiled/compiled-statement.js';
import {
  commandStatement,
  queryStatement,
  streamArrowStatement,
  streamStatement,
} from './compiled/execute-statement.js';
import type { CacheOptions, CacheConfig } from './cache/types.js';
import type { QueryRuntimeContext } from './cache/runtime-context.js';
import { executeWithCache } from './cache/cache-manager.js';
import { mergeCacheOptionsPartial, initializeCacheRuntime } from './cache/utils.js';
import { InsertBuilder, type InsertQB } from './insert-builder.js';
import type { ColumnDefaults } from '../types/insert.js';
import type { TableMetadataMap } from '../types/table-metadata.js';
import { createFullScanChecker } from './utils/full-scan.js';
import { createIdentifierChecker, type IdentifierPolicy } from './utils/identifier-policy.js';
import { observeStatement, type QueryEventHandler } from './utils/query-events.js';
import { createMissingFinalChecker } from './utils/missing-final.js';
import { redactStatement } from './compiled/redact.js';
import { SUBQUERY_SOURCE_TABLE, type InitialInsertState } from './types/builder-state.js';
import type {
  AvgResult,
  ColumnValueResult,
  QuantileColumnResult,
  SampleStatisticResult,
  SumColumnResult,
} from './types/aggregate-types.js';
import { normalizeJoinArguments } from './utils/join-keys.js';
import { normalizeFilterApplication } from './utils/filter-application.js';
import { assertSafeIdentifier } from './utils/insert-identifiers.js';
import { toLegacyQueryConfig } from './utils/query-config-compat.js';
import { applyRelationPath, resolveRelationPath } from './utils/relation-application.js';
import type {
  BuilderState,
  AnyBuilderState,
  SchemaDefinition,
  InitialState,
  UpdateOutput,
  WidenTables,
  AppendToOutput,
  BaseRow,
  AddAlias,
  AddScalar,
  AddCte,
  FromSubqueryState,
  JoinableTable,
  JoinRightColumn,
  JoinKeyPairs,
  JoinAliasArg,
  JoinResultState,
  NonTableSource,
} from './types/builder-state.js';
import {
  SelectableItem,
  CheckedSelections,
  SelectableColumn,
  ArraySelectableColumn,
  SelectionResult,
  ColumnSelectionValue
} from './types/select-types.js';

type WhereColumn<State extends AnyBuilderState> = SelectableColumn<State>;

type ColumnOperatorValue<
  Schema extends SchemaDefinition<Schema>,
  State extends BuilderState<Schema, string, any, keyof Schema, Partial<Record<string, keyof Schema>>, any, any>,
  Column extends WhereColumn<State>,
  Op extends keyof OperatorValueMap<any, Schema>
> = OperatorValueMap<ColumnSelectionValue<State, Column>, Schema>[Op];

type TableSourceMethodThis<State extends AnyBuilderState, Builder> =
  Extract<State['tables'], NonTableSource> extends never ? Builder : never;

// Union type that accepts either client type
type ClickHouseClient = NodeClickHouseClient | WebClickHouseClient;
type ScalarAlias<Alias extends string> = Alias extends `${string} ${string}` ? never : Alias;
type JoinPathTableName<
  Schema extends SchemaDefinition<Schema>,
  Path extends JoinPath<Schema, string>
> = Extract<Path['to'], keyof Schema>;
type JoinPathAlias<Path extends JoinPath<any, string>, OverrideAlias extends string | undefined> =
  OverrideAlias extends string
  ? OverrideAlias
  : Path['alias'] extends string
  ? Path['alias']
  : undefined;
type ApplyJoinPathState<
  Schema extends SchemaDefinition<Schema>,
  State extends AnyBuilderState,
  Path extends JoinPath<Schema, string>,
  OverrideAlias extends string | undefined = undefined
> = JoinPathAlias<Path, OverrideAlias> extends string
  ? AddAlias<
    WidenTables<State, JoinPathTableName<Schema, Path>>,
    JoinPathAlias<Path, OverrideAlias>,
    JoinPathTableName<Schema, Path>
  >
  : WidenTables<State, JoinPathTableName<Schema, Path>>;
type ApplyJoinPathChainState<
  Schema extends SchemaDefinition<Schema>,
  State extends AnyBuilderState,
  Paths extends readonly JoinPath<Schema, string>[]
> = Paths extends readonly [infer First, ...infer Rest]
  ? First extends JoinPath<Schema, string>
  ? Rest extends readonly JoinPath<Schema, string>[]
  ? ApplyJoinPathChainState<Schema, ApplyJoinPathState<Schema, State, First>, Rest>
  : ApplyJoinPathState<Schema, State, First>
  : State
  : State;
/** Operators whose value is a table name, written into the SQL. */
const TABLE_OPERATORS = new Set<FilterOperator>(['inTable', 'globalInTable']);

const ADVANCED_IN_OPERATORS = new Set<FilterOperator>([
  'globalIn',
  'globalNotIn',
  'inSubquery',
  'globalInSubquery',
  'inTable',
  'globalInTable',
  'inTuple',
  'globalInTuple',
]);

export interface ExecuteOptions {
  queryId?: string;
  cache?: CacheOptions | false;
  abortSignal?: AbortSignal;
  /**
   * Receives the rows and bytes the server read for this query. Not called
   * when the rows come from the cache or from another call's running query.
   */
  onStatistics?: (statistics: QueryStatistics) => void;
  /**
   * Called when the rows come from the cache or from another call's running
   * query, so this call ran none. A stale cached result can still refresh in
   * the background; `onStatistics` then receives that query's statistics.
   */
  onCached?: () => void;
}

export interface StreamOptions {
  abortSignal?: AbortSignal;
}

export interface ClickHouseConnectionOptions extends Omit<BaseClickHouseClientConfigOptions, 'host' | 'clickhouse_settings'> {
  /**
   * @deprecated Use `url` instead. `host` is kept for backward compatibility.
   */
  host?: BaseClickHouseClientConfigOptions['host'];
  clickhouse_settings?: ClickHouseSettings;
}

/**
 * Configuration for client-based connections.
 */
export interface ClickHouseClientConfig extends ClickHouseConnectionOptions {
  /** Pre-configured ClickHouse client instance. */
  client: ClickHouseClient;
}

/**
 * Configuration options for ClickHouse connections.
 * Either provide a client instance OR connection details, but not both.
 */
export type ClickHouseConfig = ClickHouseConnectionOptions | ClickHouseClientConfig;

export type IntegerJsonEncoding = 'quoted' | 'server-default';

export type ArrowCompression = 'none' | 'server-default';

/**
 * Where query values are bound.
 *
 * - `client` (the 2.x default): values are escaped and rendered into the SQL text.
 * - `server`: values are sent as typed ClickHouse query parameters
 *   (`{hq_p0:UInt8}` plus `query_params`) and never enter the SQL text. Each
 *   value gets the type ClickHouse gives the literal `client` mode would render,
 *   so queries return the same results. This becomes the default in 3.0.
 */
export type ParameterBinding = 'client' | 'server';

/** Options owned by HypeQuery's built-in ClickHouse adapter. */
export interface ClickHouseAdapterOptions {
  /**
   * Controls whether the adapter requests precision-safe JSON strings for
   * `Int64` and wider values.
   *
   * - `quoted` (default) sends `output_format_json_quote_64bit_integers: 1`.
   * - `server-default` omits that adapter-owned setting, which is required for
   *   strict `readonly = 1` connections whose profile does not already enable
   *   it. Such servers may return wide integers as precision-losing numbers.
   *
   * Explicit connection-level and per-query ClickHouse settings remain
   * authoritative in either mode.
   */
  integerJsonEncoding?: IntegerJsonEncoding;
  /**
   * Controls whether Arrow streams request uncompressed record batches.
   *
   * - `none` (default) sends `output_format_arrow_compression_method: 'none'`,
   *   because JavaScript Arrow readers ship without the LZ4 codec ClickHouse
   *   uses by default.
   * - `server-default` omits that adapter-owned setting, which is required for
   *   strict `readonly = 1` connections whose profile does not already set it
   *   to `'none'`. Batches then use the server's compression method.
   *
   * Explicit connection-level and per-call ClickHouse settings remain
   * authoritative in either mode.
   */
  arrowCompression?: ArrowCompression;
  /**
   * Where query values are bound; see {@link ParameterBinding}. Applies to
   * every positional call through this adapter: builder queries, `rawQuery()`,
   * streams and dataset queries. Compiled statements (`db.query()` and friends)
   * always bind server-side.
   *
   * @default 'client'
   */
  parameterBinding?: ParameterBinding;
  /**
   * Checks the ClickHouse settings each query sends against an allowlist
   * (`DEFAULT_ALLOWED_SETTINGS` plus `allow`). `warn` reports each unlisted
   * setting once; `enforce` rejects the query. Off when omitted.
   */
  settingsPolicy?: SettingsPolicy;
}

/** Configuration accepted by HypeQuery's built-in ClickHouse adapter. */
export type ClickHouseAdapterConfig = ClickHouseConfig & ClickHouseAdapterOptions;

/**
 * Type guard to check if a config is a client-based configuration.
 */
export function isClientConfig(config: ClickHouseConfig): config is ClickHouseClientConfig {
  return 'client' in config && config.client !== undefined;
}

/**
 * A type-safe query builder for ClickHouse databases.
 * The builder carries a single state object that encodes scope, output, and schema metadata.
 */
export class QueryBuilder<
  Schema extends SchemaDefinition<Schema>,
  State extends BuilderState<Schema, string, any, keyof Schema, Partial<Record<string, keyof Schema>>, any, any>
> {
  private static relationships: JoinRelationships<any>;

  private query: SelectQueryNode<State['output'], Schema>;
  private tableName: string;
  private state: State;
  private aggregations: AggregationFeature<Schema, State>;
  private joins: JoinFeature<Schema, State>;
  private filtering: FilteringFeature<Schema, State>;
  private analytics: AnalyticsFeature<Schema, State>;
  private executor: ExecutorFeature<Schema, State>;
  private modifiers: QueryModifiersFeature<Schema, State>;
  private crossFiltering: CrossFilteringFeature<Schema, State>;
  private runtime: QueryRuntimeContext;
  private adapter: DatabaseAdapter;
  private dialect: SqlDialect;
  private cacheOptions?: CacheOptions;
  private queryTransforms: Array<QueryNodeTransform<State['output'], Schema>> = [];

  constructor(
    tableName: string,
    state: State,
    runtime: QueryRuntimeContext,
    adapter: DatabaseAdapter,
    dialect: SqlDialect,
    source?: SourceNode,
  ) {
    this.tableName = tableName;
    this.query = createSelectQueryNode({
      from: source ?? {
        kind: 'table',
        name: tableName,
      },
    });
    this.state = state;
    this.runtime = runtime;
    this.adapter = adapter;
    this.dialect = dialect;
    this.aggregations = new AggregationFeature(this);
    this.joins = new JoinFeature(this);
    this.filtering = new FilteringFeature(this);
    this.analytics = new AnalyticsFeature(this);
    this.executor = new ExecutorFeature(this);
    this.modifiers = new QueryModifiersFeature(this);
    this.crossFiltering = new CrossFilteringFeature(this);
  }

  private fork<
    NextState extends BuilderState<
      Schema,
      string,
      any,
      State['baseTable'],
      Partial<Record<string, keyof Schema>>,
      any,
      State['base']
    >
  >(
    state: NextState,
    query: SelectQueryNode<NextState['output'], Schema>
  ): QueryBuilder<Schema, NextState> {
    return this.transition(state, query);
  }

  private transition<
    NextState extends BuilderState<
      Schema,
      string,
      any,
      State['baseTable'],
      Partial<Record<string, keyof Schema>>,
      any,
      State['base']
    >
  >(
    state: NextState,
    query: SelectQueryNode<NextState['output'], Schema>
  ): QueryBuilder<Schema, NextState> {
    const builder = new QueryBuilder<Schema, NextState>(this.tableName, state, this.runtime, this.adapter, this.dialect);
    builder.query = cloneSelectQueryNode(query);
    builder.cacheOptions = this.cacheOptions ? { ...this.cacheOptions } : undefined;
    builder.queryTransforms = [...this.queryTransforms] as Array<QueryNodeTransform<NextState['output'], Schema>>;
    return builder;
  }

  private cloneMutable(): this {
    return this.fork(this.state, this.query) as this;
  }

  private assignQuery(
    builder: this,
    query: SelectQueryNode<State['output'], Schema>
  ): this {
    builder.query = cloneSelectQueryNode(query);
    return builder;
  }

  private updateQuery(
    updater: (
      query: SelectQueryNode<State['output'], Schema>
    ) => SelectQueryNode<State['output'], Schema>
  ): this {
    return this.assignQuery(this.cloneMutable(), updater(this.query));
  }

  private assertTableSource(feature: 'FINAL' | 'PREWHERE', innerMethod: 'final()' | 'prewhere()'): void {
    if (this.query.from?.kind === 'subquery') {
      throw new Error(
        `${feature} can only be applied to a table source. Apply ${innerMethod} to the inner query before passing it to db.from().`
      );
    }
    if (this.query.from?.kind === 'table' && this.query.from.cte) {
      throw new Error(
        `${feature} can only be applied to a table source, and "${this.query.from.name}" is a CTE.`
      );
    }
  }

  private withAliasesState<
    NextState extends BuilderState<
      Schema,
      string,
      any,
      State['baseTable'],
      Partial<Record<string, keyof Schema>>,
      any,
      State['base']
    >
  >(aliases: NextState['aliases']): NextState {
    return {
      ...this.state,
      aliases,
    } as unknown as NextState;
  }

  private buildSelectState<NextOutput>(output: NextOutput): UpdateOutput<State, NextOutput> {
    return {
      ...this.state,
      output,
    } as UpdateOutput<State, NextOutput>;
  }

  private buildSelectQuery<NextOutput>(selections: string[]): SelectQueryNode<NextOutput, Schema> {
    return {
      ...this.query,
      select: selections.map(selection => ({ kind: 'selection' as const, selection })),
      orderBy: this.query.orderBy?.map(({ column, direction }) => ({
        kind: 'order-by-item' as const,
        column: String(column),
        direction,
      })),
    };
  }

  private createDetachedBuilder(): this {
    const builder = new QueryBuilder<Schema, State>(
      this.tableName,
      this.state,
      this.runtime,
      this.adapter,
      this.dialect
    ) as this;
    builder.query = createSelectQueryNode();
    builder.cacheOptions = this.cacheOptions ? { ...this.cacheOptions } : undefined;
    builder.queryTransforms = [...this.queryTransforms];
    return builder;
  }

  private runDraftCallback(seed: this, callback: (builder: this) => void): this {
    let current: QueryBuilder<Schema, State> = seed;

    // Group callbacks expect fluent chaining, so the draft keeps rebinding
    // method calls to the latest immutable builder instance produced so far.
    const draft = new Proxy(seed as object, {
      get: (_target, prop, receiver) => {
        const value = Reflect.get(current as object, prop, receiver);
        if (typeof value !== 'function') {
          return value;
        }

        return (...args: unknown[]) => {
          const result = value.apply(current, args);
          if (result instanceof QueryBuilder) {
            current = result;
            return draft;
          }
          return result;
        };
      },
    });

    callback(draft as this);
    return current as this;
  }

  debug() {
    console.log('Current Type:', {
      state: this.state,
      query: this.query
    });
    return this;
  }

  cache(options: CacheOptions | false): this {
    const next = this.cloneMutable();
    if (options === false) {
      next.cacheOptions = { mode: 'no-store', ttlMs: 0, staleTtlMs: 0, cacheTimeMs: 0 };
      return next;
    }
    next.cacheOptions = mergeCacheOptionsPartial(next.cacheOptions, options);
    return next;
  }

  /**
   * Adds a CTE to the query. The alias becomes a typed join target when its
   * columns are known — derived from the builder passed in, or declared
   * alongside a raw SQL body.
   *
   * @example
   * ```ts
   * const activeUsers = db.table('users').select(['id', 'user_name']).where('status', 'eq', 'active');
   *
   * db.table('orders')
   *   .withCTE('active_users', activeUsers)
   *   .innerJoin('active_users', 'user_id', 'active_users.id')
   *   .select(['orders.id', 'active_users.user_name']);
   * ```
   */
  withCTE<Alias extends string, SubqueryState extends AnyBuilderState>(
    alias: Alias,
    subquery: QueryBuilder<any, SubqueryState>
  ): QueryBuilder<Schema, AddCte<State, Alias, SubqueryState['output']>>;
  withCTE<Alias extends string, Columns extends Record<string, ColumnType>>(
    alias: Alias,
    sql: string | RawCteBody,
    columns: Columns
  ): QueryBuilder<Schema, AddCte<State, Alias, Columns>>;
  withCTE(alias: string, sql: string | RawCteBody): this;
  // Preserve callers whose body is chosen dynamically from SQL or a builder.
  withCTE(alias: string, subquery: CteBody): this;
  // Overloads expose the precise state. The implementation erases only State
  // because QueryBuilder instances with different states are not assignable.
  withCTE(
    alias: string,
    subquery: CteBody,
    columns?: Record<string, ColumnType>
  ): QueryBuilder<Schema, any> {
    return this.addCte(alias, subquery, columns, false);
  }

  /**
   * Adds a recursive CTE, rendering the clause as `WITH RECURSIVE`. The body
   * must be raw SQL: its recursive term references the CTE's own alias, which
   * no builder can express.
   *
   * ClickHouse requires `enable_analyzer` (on by default from 24.8), a
   * `UNION ALL` between the seed and the recursive term, and stops at
   * `max_recursive_cte_evaluation_depth` (1000 by default).
   *
   * @example
   * ```ts
   * db.table('asset')
   *   .withRecursiveCTE(
   *     'descendants',
   *     {
   *       sql: `
   *         SELECT {rootId:UUID} AS id
   *         UNION ALL
   *         SELECT link.child_id AS id
   *         FROM asset_link AS link
   *         INNER JOIN descendants AS walked ON link.parent_id = walked.id
   *       `,
   *       parameters: { rootId },
   *     },
   *     { id: 'UUID' },
   *   )
   *   .innerJoin('descendants', 'id', 'descendants.id');
   * ```
   */
  withRecursiveCTE<Alias extends string, Columns extends Record<string, ColumnType>>(
    alias: Alias,
    body: string | RawCteBody,
    columns: Columns
  ): QueryBuilder<Schema, AddCte<State, Alias, Columns>>;
  withRecursiveCTE(alias: string, body: string | RawCteBody): this;
  withRecursiveCTE(
    alias: string,
    body: string | RawCteBody,
    columns?: Record<string, ColumnType>
  ): QueryBuilder<Schema, any> {
    return this.addCte(alias, body, columns, true);
  }

  private addCte(
    alias: string,
    subquery: CteBody,
    columns: Record<string, ColumnType> | undefined,
    recursive: boolean
  ) {
    assertSafeIdentifier(alias, 'CTE alias');
    for (const column of Object.keys(columns ?? {})) {
      assertSafeIdentifier(column, 'CTE column');
    }

    const nextConfig = this.analytics.addCTE(alias, subquery, { recursive });

    // A raw body with no declared columns exposes nothing to type against, so
    // the alias stays unregistered rather than registering an empty shape.
    if (!(subquery instanceof QueryBuilder) && !columns) {
      return this.assignQuery(this.cloneMutable(), nextConfig);
    }

    // Columns are carried by the state's type; a builder CTE takes its shape
    // from the subquery's output type, so the runtime value stays empty.
    const shape = columns ?? {};

    const nextState = {
      ...this.state,
      ctes: { ...this.state.ctes, [alias]: shape },
    };
    return this.transition(nextState, nextConfig);
  }

  // --- Analytics Helper: Add a scalar WITH alias.
  withScalar<Alias extends string, TValue>(
    alias: ScalarAlias<Alias>,
    expressionBuilder: (expr: PredicateBuilder<State>) => PredicateExpression<TValue>
  ): QueryBuilder<Schema, AddScalar<State, Alias, TValue>> {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(alias)) {
      throw new Error(
        `Invalid scalar alias "${alias}". Use an unquoted SQL identifier (letters, numbers, underscore; cannot start with a number).`
      );
    }
    const expression = expressionBuilder(createPredicateBuilder<State>());
    const nextConfig = this.analytics.addScalar(alias, expression);
    const nextScalars = {
      ...this.state.scalars,
      [alias]: undefined as TValue,
    } as AddScalar<State, Alias, TValue>['scalars'];
    const nextState: AddScalar<State, Alias, TValue> = {
      ...this.state,
      scalars: nextScalars,
    };

    return this.transition<AddScalar<State, Alias, TValue>>(nextState, nextConfig);
  }

  /**
 * Groups results by a time interval using a specified ClickHouse function.
 * 
 * @param column - The column containing the date or timestamp.
 * @param interval - The interval value. For example, "1 day" or "15 minute".
 *                   This is only used when the method is 'toStartOfInterval'.
 * @param method - The time bucketing function to use.
 *                 Defaults to 'toStartOfInterval'.
 *                 Other valid values include 'toStartOfMinute', 'toStartOfHour',
 *                 'toStartOfDay', 'toStartOfWeek', 'toStartOfMonth', 'toStartOfQuarter', and 'toStartOfYear'.
 * @returns The current QueryBuilder instance.
 */
  groupByTimeInterval(
    column: SelectableColumn<State>,
    interval: string,
    method: 'toStartOfInterval' | 'toStartOfMinute' | 'toStartOfHour' | 'toStartOfDay' | 'toStartOfWeek' | 'toStartOfMonth' | 'toStartOfQuarter' | 'toStartOfYear' = 'toStartOfInterval'
  ): this {
    this.runtime.checkIdentifiers?.('column', String(column));
    return this.updateQuery(() => this.analytics.addTimeInterval(
      String(column),
      interval,
      method,
      this.dialect,
    ));
  }

  /**
   * Appends a trusted SQL condition to the HAVING clause.
   *
   * @example
   * ```ts
   * db.table('orders').sum('amount', 'total').groupBy('customer_id').havingRaw('total > 1000');
   * ```
   */
  havingRaw(sql: string): this {
    return this.updateQuery(query => ({
      ...query,
      having: [...(query.having || []), { kind: 'having' as const, expression: sql }],
    }));
  }

  /**
   * Appends a trusted SQL condition to the HAVING clause.
   *
   * @deprecated The name hides that this adds to HAVING. Use `havingRaw()`,
   * which does the same thing. Removed in 3.0.
   */
  raw(sql: string): this {
    return this.havingRaw(sql);
  }

  // --- Analytics Helper: Add query settings.
  settings(opts: ClickHouseSettings): this {
    return this.updateQuery(() => this.analytics.addSettings(opts));
  }

  final(this: TableSourceMethodThis<State, this>): this;
  final(): this {
    this.assertTableSource('FINAL', 'final()');

    return this.updateQuery(query => ({
      ...query,
      from: {
        ...(query.from?.kind === 'table' ? query.from : { kind: 'table', name: this.tableName }),
        final: true,
      },
    }));
  }

  /**
   * Marks reading this table without `FINAL` as intended, which silences the
   * development warning for `ReplacingMergeTree` tables. The SQL is unchanged.
   *
   * @example
   * ```ts
   * db.table('orders').allowDuplicates().max('updated_at', 'last_update');
   * ```
   */
  allowDuplicates(this: TableSourceMethodThis<State, this>): this;
  allowDuplicates(): this {
    return this.updateQuery(query => (
      query.from?.kind === 'table'
        ? { ...query, from: { ...query.from, allowDuplicates: true } }
        : query
    ));
  }

  /**
   * Marks filtering this table without its sorting key as intended, which
   * silences the development warning. The SQL is unchanged.
   *
   * @example
   * ```ts
   * db.table('events').allowFullScan().where('status', 'eq', 'failed').count('id', 'failures');
   * ```
   */
  allowFullScan(this: TableSourceMethodThis<State, this>): this;
  allowFullScan(): this {
    return this.updateQuery(query => (
      query.from?.kind === 'table'
        ? { ...query, from: { ...query.from, allowFullScan: true } }
        : query
    ));
  }

  /**
   * Applies a set of cross filters to the current query.
   * All filter conditions from the provided CrossFilter are added to the query.
   * @param crossFilter - An instance of CrossFilter containing shared filter conditions.
   * @returns The current QueryBuilder instance.
   */
  applyCrossFilters<TableName extends Extract<keyof Schema, string>>(crossFilter: CrossFilter<Schema, TableName>): this;
  applyCrossFilters(crossFilter: CrossFilter<AnySchema, string>): this;
  applyCrossFilters(
    crossFilter: CrossFilter<Schema, Extract<keyof Schema, string>> | CrossFilter<AnySchema, string>
  ): this {
    return this.crossFiltering.applyCrossFilters(
      crossFilter as unknown as CrossFilter<Schema, Extract<keyof Schema, string>>
    ) as this;
  }


  /**
   * Selects specific columns from the table.
   * @template K - The keys/columns to select
   * @param {K[] | '*'} columnsOrAsterisk - Array of column names to select or '*' for all columns
   * @returns {QueryBuilder} A new QueryBuilder instance with updated types
   * @example
   * ```ts
   * builder.select(['id', 'name'])
   * builder.select('*')
   * ```
   */
  select(columnsOrAsterisk: '*'): QueryBuilder<Schema, UpdateOutput<State, BaseRow<State>>>;
  select<const Selections extends ReadonlyArray<SelectableItem<State>>>(
    columnsOrAsterisk: CheckedSelections<State, Selections>
  ): QueryBuilder<Schema, UpdateOutput<State, SelectionResult<State, Selections[number]>>>;
  select<Selections extends ReadonlyArray<SelectableItem<State>>>(columnsOrAsterisk: '*' | Selections) {
    if (columnsOrAsterisk === '*') {
      type NextOutput = BaseRow<State>;
      return this.fork(
        this.buildSelectState<NextOutput>({} as NextOutput),
        this.buildSelectQuery<NextOutput>(['*']),
      );
    }

    const columns = columnsOrAsterisk as Selections;

    const processedColumns = columns.map(col => {
      if (typeof col === 'object' && col !== null && '__type' in col) {
        return (col as SqlExpression).toSql();
      }
      const name = String(col);
      this.runtime.checkIdentifiers?.('selection', name);
      return name;
    });

    type NextOutput = SelectionResult<State, Selections[number]>;
    return this.fork(
      this.buildSelectState<NextOutput>({} as NextOutput),
      this.buildSelectQuery<NextOutput>(processedColumns),
    );
  }

  selectConst<const Selections extends ReadonlyArray<SelectableItem<State>>>(
    ...columns: CheckedSelections<State, Selections>
  ): QueryBuilder<Schema, UpdateOutput<State, SelectionResult<State, Selections[number]>>> {
    return this.select(columns);
  }

  sum<Column extends SelectableColumn<State>, Alias extends string = `${Column & string}_sum`>(
    column: Column,
    alias?: Alias
  ): QueryBuilder<Schema, AppendToOutput<State, Record<Alias, SumColumnResult<State, Column>>>> {
    return this.applyAggregation<Column, Alias, SumColumnResult<State, Column>>(column, alias, 'sum', (col, finalAlias) =>
      this.aggregations.sum(col, finalAlias)
    );
  }

  count<Column extends SelectableColumn<State>, Alias extends string = `${Column & string}_count`>(
    column: Column,
    alias?: Alias
  ): QueryBuilder<Schema, AppendToOutput<State, Record<Alias, string>>> {
    return this.applyAggregation(column, alias, 'count', (col, finalAlias) =>
      this.aggregations.count(col, finalAlias)
    );
  }

  avg<Column extends SelectableColumn<State>, Alias extends string = `${Column & string}_avg`>(
    column: Column,
    alias?: Alias
  ): QueryBuilder<Schema, AppendToOutput<State, Record<Alias, AvgResult>>> {
    return this.applyAggregation<Column, Alias, AvgResult>(column, alias, 'avg', (col, finalAlias) =>
      this.aggregations.avg(col, finalAlias)
    );
  }

  min<Column extends SelectableColumn<State>, Alias extends string = `${Column & string}_min`>(
    column: Column,
    alias?: Alias
  ): QueryBuilder<Schema, AppendToOutput<State, Record<Alias, ColumnValueResult<State, Column>>>> {
    return this.applyAggregation<Column, Alias, ColumnValueResult<State, Column>>(column, alias, 'min', (col, finalAlias) =>
      this.aggregations.min(col, finalAlias)
    );
  }

  max<Column extends SelectableColumn<State>, Alias extends string = `${Column & string}_max`>(
    column: Column,
    alias?: Alias
  ): QueryBuilder<Schema, AppendToOutput<State, Record<Alias, ColumnValueResult<State, Column>>>> {
    return this.applyAggregation<Column, Alias, ColumnValueResult<State, Column>>(column, alias, 'max', (col, finalAlias) =>
      this.aggregations.max(col, finalAlias)
    );
  }

  countDistinct<Column extends keyof BaseRow<State>, Alias extends string = `${Column & string}_countDistinct`>(
    column: Column,
    alias?: Alias
  ): QueryBuilder<Schema, AppendToOutput<State, Record<Alias, string>>> {
    return this.applyAggregation(column, alias, 'countDistinct', (col, finalAlias) =>
      this.aggregations.countDistinct(col, finalAlias)
    );
  }

  /** Value of `column` on the row where `argColumn` is greatest (ClickHouse `argMax`). */
  argMax<Column extends SelectableColumn<State>, Alias extends string = `${Column & string}_argMax`>(
    column: Column,
    argColumn: SelectableColumn<State>,
    alias?: Alias
  ): QueryBuilder<Schema, AppendToOutput<State, Record<Alias, ColumnValueResult<State, Column>>>> {
    this.runtime.checkIdentifiers?.('column', String(argColumn));
    return this.applyAggregation<Column, Alias, ColumnValueResult<State, Column>>(column, alias, 'argMax', (col, finalAlias) =>
      this.aggregations.argMax(col, String(argColumn), finalAlias)
    );
  }

  /** Value of `column` on the row where `argColumn` is smallest (ClickHouse `argMin`). */
  argMin<Column extends SelectableColumn<State>, Alias extends string = `${Column & string}_argMin`>(
    column: Column,
    argColumn: SelectableColumn<State>,
    alias?: Alias
  ): QueryBuilder<Schema, AppendToOutput<State, Record<Alias, ColumnValueResult<State, Column>>>> {
    this.runtime.checkIdentifiers?.('column', String(argColumn));
    return this.applyAggregation<Column, Alias, ColumnValueResult<State, Column>>(column, alias, 'argMin', (col, finalAlias) =>
      this.aggregations.argMin(col, String(argColumn), finalAlias)
    );
  }

  /** Approximate percentile of `column` at `level` in [0, 1] (ClickHouse `quantile(level)`). */
  quantile<Column extends SelectableColumn<State>, Alias extends string = `${Column & string}_quantile`>(
    column: Column,
    level: number,
    alias?: Alias
  ): QueryBuilder<Schema, AppendToOutput<State, Record<Alias, QuantileColumnResult<State, Column>>>> {
    return this.applyAggregation<Column, Alias, QuantileColumnResult<State, Column>>(column, alias, 'quantile', (col, finalAlias) =>
      this.aggregations.quantile(col, level, finalAlias)
    );
  }

  /** Sample standard deviation of `column` (ClickHouse `stddevSamp`). */
  stddev<Column extends SelectableColumn<State>, Alias extends string = `${Column & string}_stddev`>(
    column: Column,
    alias?: Alias
  ): QueryBuilder<Schema, AppendToOutput<State, Record<Alias, SampleStatisticResult>>> {
    return this.applyAggregation<Column, Alias, SampleStatisticResult>(column, alias, 'stddev', (col, finalAlias) =>
      this.aggregations.stddev(col, finalAlias)
    );
  }

  /**
   * Approximate number of distinct non-NULL values of `column` (ClickHouse
   * `uniq`). Uses bounded memory on high-cardinality columns; the result is an
   * estimate, not an exact count.
   */
  approxCountDistinct<
    Column extends keyof BaseRow<State>,
    Alias extends string = `${Column & string}_approxCountDistinct`,
  >(
    column: Column,
    alias?: Alias
  ): QueryBuilder<Schema, AppendToOutput<State, Record<Alias, string>>> {
    return this.applyAggregation(column, alias, 'approxCountDistinct', (col, finalAlias) =>
      this.aggregations.approxCountDistinct(col, finalAlias)
    );
  }

  /**
   * Finalize the aggregate states stored in `column` (an `AggregateFunction`
   * column of an AggregatingMergeTree table) with `stateFunction`'s `-Merge`
   * combinator: `mergeState('uniq', 'users')` selects `uniqMerge(users)`.
   * `stateFunction` must be a bare function name, without combinators.
   */
  mergeState<
    Column extends keyof BaseRow<State>,
    Alias extends string = `${Column & string}_merge`,
  >(
    stateFunction: string,
    column: Column,
    alias?: Alias
  ): QueryBuilder<Schema, AppendToOutput<State, Record<Alias, string>>> {
    return this.applyAggregation(column, alias, 'merge', (col, finalAlias) =>
      this.aggregations.mergeState(stateFunction, col, finalAlias)
    );
  }

  /** Sample variance of `column` (ClickHouse `varSamp`). */
  variance<Column extends SelectableColumn<State>, Alias extends string = `${Column & string}_variance`>(
    column: Column,
    alias?: Alias
  ): QueryBuilder<Schema, AppendToOutput<State, Record<Alias, SampleStatisticResult>>> {
    return this.applyAggregation<Column, Alias, SampleStatisticResult>(column, alias, 'variance', (col, finalAlias) =>
      this.aggregations.variance(col, finalAlias)
    );
  }

  /** `Value` is the TypeScript type of the aggregate in each result row. */
  private applyAggregation<Column extends keyof BaseRow<State>, Alias extends string, Value = string>(
    column: Column,
    alias: Alias | undefined,
    suffix: string,
    updater: (column: string, alias: Alias) => SelectQueryNode<AppendToOutput<State, Record<Alias, Value>>['output'], Schema>
  ): QueryBuilder<Schema, AppendToOutput<State, Record<Alias, Value>>> {
    const columnName = String(column);
    const finalAlias = (alias || `${columnName}_${suffix}`) as Alias;
    if (columnName !== '*') this.runtime.checkIdentifiers?.('column', columnName);
    if (alias) this.runtime.checkIdentifiers?.('alias', alias);

    type NextState = AppendToOutput<State, Record<Alias, Value>>;
    const nextState = this.buildSelectState<NextState['output']>({} as NextState['output']) as NextState;

    const nextConfig = updater(columnName, finalAlias);
    return this.fork(nextState, nextConfig);
  }

  // Make needed properties accessible to features
  getTableName() {
    return this.tableName;
  }

  getBaseTable(): State['baseTable'] {
    return this.state.baseTable;
  }

  getRuntimeContext() {
    return this.runtime;
  }

  getAdapter(): DatabaseAdapter {
    return this.adapter;
  }

  getDialect(): SqlDialect {
    return this.dialect;
  }

  getCacheOptions() {
    return this.cacheOptions;
  }

  getExecutor() {
    return this.executor;
  }

  // Delegate execution methods to feature
  toSQL(): string {
    return this.executor.toSQL();
  }

  /**
   * Compiles the query to SQL with positional `?` placeholders and its values.
   *
   * @deprecated Use `compile()`, which returns typed, named parameters that are
   * sent to ClickHouse separately from the SQL. Removed in 3.0.
   */
  toSQLWithParams(): { sql: string, parameters: any[] } {
    return this.executor.toSQLWithParams();
  }

  /**
   * Compiles the query to a {@link CompiledStatement}: SQL with typed
   * `{hq_pN:Type}` placeholders, the values beside it, and the query's
   * settings. The SQL holds no values, so it is safe to log.
   *
   * Run it with `db.query(statement)`, or hand it to any client that supports
   * ClickHouse query parameters.
   *
   * @example
   * ```ts
   * const statement = db.table('events').where('account_id', 'eq', 42).select(['id']).compile();
   * // statement.sql:        SELECT id FROM events WHERE account_id = {hq_p0:UInt8}
   * // statement.parameters: [{ name: 'hq_p0', type: 'UInt8', value: 42 }]
   * ```
   */
  compile(): CompiledStatement {
    return this.executor.compile();
  }

  /**
   * The query's SQL with each bound value replaced by its type, for logs and
   * error reports. With no bound values it is the query itself. Values written
   * by hand inside `raw()` are not bound, so they stay visible.
   *
   * @example
   * ```ts
   * db.table('events').where('account_id', 'eq', 42).select(['id']).toRedactedSQL();
   * // SELECT id FROM events WHERE account_id = <UInt8>
   * ```
   */
  toRedactedSQL(): string {
    return redactStatement(this.compile());
  }

  /**
   * Compiles the query, writing each bound value through `placeholder`.
   *
   * The callback is called once per value, in the order the values appear in
   * the SQL, and its return value is inserted verbatim as SQL. The caller
   * owns placeholder spelling and numbering, so the statement can be embedded
   * in a larger one without renumbering it. Question marks inside literals,
   * quoted identifiers and comments are left untouched.
   *
   * @example
   * ```ts
   * const values: unknown[] = [];
   * const sql = db.table('events').where('id', 'eq', 7)
   *   .toSQLWithPlaceholders(value => `$${values.push(value)}`);
   * // SELECT * FROM events WHERE id = $1, values: [7]
   * ```
   */
  toSQLWithPlaceholders(placeholder: (value: unknown) => string): string {
    return this.executor.toSQLWithPlaceholders(placeholder);
  }

  execute(options?: ExecuteOptions): Promise<State['output'][]> {
    return executeWithCache(this, options);
  }

  async stream(options?: StreamOptions): Promise<ReadableStream<State['output'][]>> {
    return this.executor.stream(options);
  }

  /**
   * Streams the result as Arrow IPC stream bytes, with ClickHouse's native
   * column types, for any Arrow reader to decode:
   *
   * ```ts
   * import { RecordBatchReader } from 'apache-arrow';
   *
   * const bytes = await db.table('events').select(['id', 'data']).streamArrow();
   * for await (const batch of await RecordBatchReader.from(bytes)) {
   *   batch.getChild('id');
   * }
   * ```
   *
   * The bytes can also be passed on unchanged, e.g. as an HTTP response body.
   * A ClickHouse failure after the first batches errors the stream, and so
   * does a body that ends without Arrow's end-of-stream marker. ClickHouse
   * 25.11+ marks the failure, so the error is ClickHouse's own; older servers
   * do not, so the error carries ClickHouse's message only where it can be
   * recovered from the body.
   */
  async streamArrow(options?: StreamOptions): Promise<ReadableStream<Uint8Array>> {
    return this.executor.streamArrow(options);
  }

  /**
   * Processes each row in a stream with the provided callback function
   * @param callback Function to call for each row in the stream
   */
  async streamForEach<R = void>(
    callback: (row: State['output']) => R | Promise<R>,
    options?: StreamOptions
  ): Promise<void> {
    const stream = await this.stream(options);
    const reader = stream.getReader();

    try {
      while (true) {
        const { done, value: rows } = await reader.read();
        if (done) break;

        for (const row of rows) {
          await callback(row);
        }
      }
    } finally {
      reader.releaseLock();
    }
  }

  private validateFilterValue<Column extends SelectableColumn<State>>(
    column: Column | Column[],
    operator: FilterOperator,
    value: any
  ) {
    // Handle tuple columns
    if (Array.isArray(column)) {
      // For tuple operations, we don't validate individual column types
      // as they might be cross-table references
      return;
    }

    // Skip validation for advanced IN operators - they handle their own validation
    if (ADVANCED_IN_OPERATORS.has(operator) || operator === 'isNull' || operator === 'isNotNull') {
      return;
    }

    const columnName = String(column);
    if (FilterValidator.validateJoinedColumn(columnName)) return;

    const baseColumns = this.state.base as Record<string, ColumnType>;
    const columnType = baseColumns[columnName as keyof typeof baseColumns];
    FilterValidator.validateFilterCondition(
      { column: columnName, operator, value },
      columnType
    );
  }

  private applyFilter(
    clause: 'where' | 'prewhere',
    conjunction: 'AND' | 'OR',
    columnOrColumns: WhereColumn<State> | WhereColumn<State>[] | ((expr: PredicateBuilder<State>) => PredicateExpression),
    operator?: FilterOperator,
    value?: any
  ): this {
    if (clause === 'prewhere') {
      this.assertTableSource('PREWHERE', 'prewhere()');
    }

    const normalized = normalizeFilterApplication(
      clause,
      conjunction,
      columnOrColumns as string | string[] | ((expr: PredicateBuilder<any>) => PredicateExpression),
      operator,
      value,
      builder => builder(createPredicateBuilder<State>())
    );

    if (normalized.kind === 'expression') {
      return this.updateQuery(() => this.filtering.addExpressionCondition(clause, conjunction, normalized.expression));
    }

    this.runtime.checkIdentifiers?.('column', normalized.column);
    if (TABLE_OPERATORS.has(normalized.operator)) this.runtime.checkIdentifiers?.('table', String(normalized.value));
    this.validateFilterValue(normalized.validationTarget as WhereColumn<State> | WhereColumn<State>[], normalized.operator, normalized.value);
    return this.updateQuery(() => this.filtering.addCondition(
      clause,
      conjunction,
      normalized.column,
      normalized.operator,
      normalized.value
    ));
  }

  /**
   * Adds a WHERE clause to filter results.
   * @template K - The column key type
   * @param {K} column - The column to filter on
   * @param {FilterOperator} operator - The comparison operator
   * @param {any} value - The value to compare against
   * @returns {this} The current QueryBuilder instance
   * @example
   * ```ts
   * builder.where('age', 'gt', 18)
   * ```
   */
  where(
    expressionBuilder: (expr: PredicateBuilder<State>) => PredicateExpression
  ): this;
  where<Column extends WhereColumn<State>, Op extends keyof OperatorValueMap<any, Schema>>(
    columnOrColumns: Column | Column[],
    operator: Op,
    value: ColumnOperatorValue<Schema, State, Column, Op>
  ): this;
  /**
   * Adds a WHERE clause for tuple IN operations.
   * @template K - The column keys type
   * @param {K[]} columns - The columns to filter on (for tuple operations)
   * @param {'inTuple' | 'globalInTuple'} operator - The tuple IN operator
   * @param {any} value - The array of tuples to compare against
   * @returns {this} The current QueryBuilder instance
   * @example
   * ```ts
   * builder.where(['counter_id', 'user_id'], 'inTuple', [[34, 123], [101500, 456]])
   * ```
   */
  where<Column extends WhereColumn<State>>(
    columns: Column[],
    operator: 'inTuple' | 'globalInTuple',
    value: any
  ): this;
  where<Column extends WhereColumn<State>, Op extends keyof OperatorValueMap<any, Schema>>(
    columnOrColumns: Column | Column[] | ((expr: PredicateBuilder<State>) => PredicateExpression),
    operator?: Op,
    value?: any
  ): this {
    return this.applyFilter('where', 'AND', columnOrColumns, operator as FilterOperator | undefined, value);
  }

  orWhere(
    expressionBuilder: (expr: PredicateBuilder<State>) => PredicateExpression
  ): this;
  orWhere<Column extends WhereColumn<State>>(
    column: Column,
    operator: FilterOperator,
    value: any
  ): this;
  orWhere<Column extends WhereColumn<State>>(
    columns: Column[],
    operator: 'inTuple' | 'globalInTuple',
    value: any
  ): this;
  orWhere<Column extends WhereColumn<State>>(
    columnOrColumns: Column | Column[] | ((expr: PredicateBuilder<State>) => PredicateExpression),
    operator?: FilterOperator,
    value?: any
  ): this {
    return this.applyFilter('where', 'OR', columnOrColumns, operator, value);
  }

  prewhere(
    this: TableSourceMethodThis<State, this>,
    expressionBuilder: (expr: PredicateBuilder<State>) => PredicateExpression
  ): this;
  prewhere<Column extends WhereColumn<State>, Op extends keyof OperatorValueMap<any, Schema>>(
    this: TableSourceMethodThis<State, this>,
    columnOrColumns: Column | Column[],
    operator: Op,
    value: ColumnOperatorValue<Schema, State, Column, Op>
  ): this;
  prewhere<Column extends WhereColumn<State>>(
    this: TableSourceMethodThis<State, this>,
    columns: Column[],
    operator: 'inTuple' | 'globalInTuple',
    value: any
  ): this;
  prewhere<Column extends WhereColumn<State>, Op extends keyof OperatorValueMap<any, Schema>>(
    columnOrColumns: Column | Column[] | ((expr: PredicateBuilder<State>) => PredicateExpression),
    operator?: Op,
    value?: any
  ): this {
    return this.applyFilter('prewhere', 'AND', columnOrColumns, operator as FilterOperator | undefined, value);
  }

  orPrewhere(
    this: TableSourceMethodThis<State, this>,
    expressionBuilder: (expr: PredicateBuilder<State>) => PredicateExpression
  ): this;
  orPrewhere<Column extends WhereColumn<State>>(
    this: TableSourceMethodThis<State, this>,
    column: Column,
    operator: FilterOperator,
    value: any
  ): this;
  orPrewhere<Column extends WhereColumn<State>>(
    this: TableSourceMethodThis<State, this>,
    columns: Column[],
    operator: 'inTuple' | 'globalInTuple',
    value: any
  ): this;
  orPrewhere<Column extends WhereColumn<State>>(
    columnOrColumns: Column | Column[] | ((expr: PredicateBuilder<State>) => PredicateExpression),
    operator?: FilterOperator,
    value?: any
  ): this {
    return this.applyFilter('prewhere', 'OR', columnOrColumns, operator, value);
  }

  /**
   * Creates a parenthesized group of WHERE conditions joined with AND/OR operators.
   * @param {Function} callback - Function that builds the conditions within the group
   * @returns {this} The current QueryBuilder instance
   * @example
   * ```ts
   * builder.whereGroup(qb => {
   *   qb.where('status', 'eq', 'active').orWhere('status', 'eq', 'pending');
   * })
   * ```
   */
  whereGroup(callback: (builder: this) => void): this {
    const groupBuilder = this.runDraftCallback(this.createDetachedBuilder(), callback);
    return this.updateQuery(() => this.filtering.addGroup('where', 'AND', groupBuilder.getQueryNode().where));
  }

  /**
   * Creates a parenthesized group of WHERE conditions joined with OR operator.
   * @param {Function} callback - Function that builds the conditions within the group
   * @returns {this} The current QueryBuilder instance
   * @example
   * ```ts
   * builder.orWhereGroup(qb => {
   *   qb.where('status', 'eq', 'active').orWhere('status', 'eq', 'pending');
   * })
   * ```
   */
  orWhereGroup(callback: (builder: this) => void): this {
    const groupBuilder = this.runDraftCallback(this.createDetachedBuilder(), callback);
    return this.updateQuery(() => this.filtering.addGroup('where', 'OR', groupBuilder.getQueryNode().where));
  }

  /**
   * Adds a GROUP BY clause.
   * @param {keyof T | Array<keyof T>} columns - Column(s) to group by
   * @returns {this} The current QueryBuilder instance
   * @example
   * ```ts
   * builder.groupBy(['category', 'status'])
   * ```
   */
  groupBy(columns: SelectableColumn<State> | Array<SelectableColumn<State>>): this {
    const normalized = Array.isArray(columns) ? columns.map(String) : String(columns);
    this.runtime.checkIdentifiers?.('column', normalized);
    return this.updateQuery(() => this.modifiers.addGroupBy(normalized));
  }

  arrayJoin(column: ArraySelectableColumn<State>): this {
    this.runtime.checkIdentifiers?.('column', String(column));
    return this.updateQuery(() => this.modifiers.addArrayJoin('ARRAY', String(column)));
  }

  leftArrayJoin(column: ArraySelectableColumn<State>): this {
    this.runtime.checkIdentifiers?.('column', String(column));
    return this.updateQuery(() => this.modifiers.addArrayJoin('LEFT ARRAY', String(column)));
  }

  limit(count: number): this {
    return this.updateQuery(() => this.modifiers.addLimit(count));
  }

  limitBy(
    count: number,
    by: SelectableColumn<State> | Array<SelectableColumn<State>>
  ): this {
    const normalized = Array.isArray(by) ? by.map(String) : String(by);
    this.runtime.checkIdentifiers?.('column', normalized);
    return this.updateQuery(() => this.modifiers.addLimitBy(count, normalized));
  }

  offset(count: number): this {
    return this.updateQuery(() => this.modifiers.addOffset(count));
  }

  /**
   * Adds an ORDER BY clause.
   * @param {keyof T} column - The column to order by
   * @param {OrderDirection} [direction='ASC'] - The sort direction
   * @returns {this} The current QueryBuilder instance
   * @example
   * ```ts
   * builder.orderBy('created_at', 'DESC')
   * ```
   */
  orderBy(
    column: SelectableColumn<State>,
    direction: OrderDirection = 'ASC'
  ): this {
    this.runtime.checkIdentifiers?.('column', String(column));
    return this.updateQuery(() => this.modifiers.addOrderBy(String(column), direction));
  }

  /**
   * Adds a HAVING clause for filtering grouped results.
   * @param {string} condition - The HAVING condition
   * @returns {this} The current QueryBuilder instance
   * @example
   * ```ts
   * builder.having('COUNT(*) > 5')
   * ```
   */
  having(condition: string): this;
  /**
   * @deprecated Positional HAVING parameters are rendered into the SQL text.
   * Write the condition with `havingRaw()` and compare against a selected
   * alias, or filter in an outer query with `db.from(...)`. Removed in 3.0.
   */
  having(condition: string, parameters?: any[]): this;
  having(condition: string, parameters?: any[]): this {
    return this.updateQuery(() => this.modifiers.addHaving(condition, parameters));
  }

  distinct(): this {
    return this.updateQuery(() => this.modifiers.setDistinct());
  }

  withTotals(): this {
    return this.updateQuery(() => this.modifiers.setWithTotals());
  }

  private addNullCheck(
    clause: 'where' | 'prewhere',
    conjunction: 'AND' | 'OR',
    column: string,
    operator: 'isNull' | 'isNotNull'
  ): this {
    this.runtime.checkIdentifiers?.('column', column);
    return this.updateQuery(() => this.filtering.addCondition(clause, conjunction, column, operator, null));
  }

  whereNull<Column extends WhereColumn<State>>(column: Column): this {
    return this.addNullCheck('where', 'AND', String(column), 'isNull');
  }

  whereNotNull<Column extends WhereColumn<State>>(column: Column): this {
    return this.addNullCheck('where', 'AND', String(column), 'isNotNull');
  }

  orWhereNull<Column extends WhereColumn<State>>(column: Column): this {
    return this.addNullCheck('where', 'OR', String(column), 'isNull');
  }

  orWhereNotNull<Column extends WhereColumn<State>>(column: Column): this {
    return this.addNullCheck('where', 'OR', String(column), 'isNotNull');
  }

  prewhereNull<Column extends WhereColumn<State>>(
    this: TableSourceMethodThis<State, this>,
    column: Column
  ): this;
  prewhereNull<Column extends WhereColumn<State>>(column: Column): this {
    this.assertTableSource('PREWHERE', 'prewhere()');
    return this.addNullCheck('prewhere', 'AND', String(column), 'isNull');
  }

  prewhereNotNull<Column extends WhereColumn<State>>(
    this: TableSourceMethodThis<State, this>,
    column: Column
  ): this;
  prewhereNotNull<Column extends WhereColumn<State>>(column: Column): this {
    this.assertTableSource('PREWHERE', 'prewhere()');
    return this.addNullCheck('prewhere', 'AND', String(column), 'isNotNull');
  }

  whereBetween<Column extends keyof BaseRow<State>>(
    column: Column,
    [min, max]: [BaseRow<State>[Column], BaseRow<State>[Column]]
  ): this {
    if (min === null || max === null) {
      throw new Error('BETWEEN values cannot be null');
    }
    return this.where(
      column,
      'between',
      [min, max] as ColumnOperatorValue<Schema, State, Column, 'between'>
    );
  }

  innerJoin<TableName extends JoinableTable<State>, Alias extends string | undefined = undefined>(
    table: TableName,
    keys: JoinKeyPairs<State, NoInfer<TableName>>,
    alias?: JoinAliasArg<State, TableName, Alias>
  ): QueryBuilder<Schema, JoinResultState<State, TableName, Alias>>;
  innerJoin<TableName extends JoinableTable<State>, Alias extends string | undefined = undefined>(
    table: TableName,
    leftColumn: keyof BaseRow<State>,
    rightColumn: JoinRightColumn<State, TableName>,
    alias?: JoinAliasArg<State, TableName, Alias>
  ): QueryBuilder<Schema, JoinResultState<State, TableName, Alias>>;
  innerJoin<TableName extends JoinableTable<State>, Alias extends string | undefined = undefined>(
    table: TableName,
    leftColumnOrKeys: keyof BaseRow<State> | JoinKeyPairs<State, TableName>,
    rightColumnOrAlias?: JoinRightColumn<State, TableName> | JoinAliasArg<State, TableName, Alias>,
    alias?: JoinAliasArg<State, TableName, Alias>
  ): QueryBuilder<Schema, JoinResultState<State, TableName, Alias>> {
    return this.applyJoin<TableName, Alias>('INNER', table, leftColumnOrKeys, rightColumnOrAlias, alias);
  }

  leftJoin<TableName extends JoinableTable<State>, Alias extends string | undefined = undefined>(
    table: TableName,
    keys: JoinKeyPairs<State, NoInfer<TableName>>,
    alias?: JoinAliasArg<State, TableName, Alias>,
    on?: JoinConditionInput | JoinConditionInput[]
  ): QueryBuilder<Schema, JoinResultState<State, TableName, Alias>>;
  leftJoin<TableName extends JoinableTable<State>, Alias extends string | undefined = undefined>(
    table: TableName,
    leftColumn: keyof BaseRow<State>,
    rightColumn: JoinRightColumn<State, TableName>,
    alias?: JoinAliasArg<State, TableName, Alias>,
    on?: JoinConditionInput | JoinConditionInput[]
  ): QueryBuilder<Schema, JoinResultState<State, TableName, Alias>>;
  leftJoin<TableName extends JoinableTable<State>, Alias extends string | undefined = undefined>(
    table: TableName,
    leftColumnOrKeys: keyof BaseRow<State> | JoinKeyPairs<State, TableName>,
    rightColumnOrAlias?: JoinRightColumn<State, TableName> | JoinAliasArg<State, TableName, Alias>,
    aliasOrOn?: JoinAliasArg<State, TableName, Alias> | JoinConditionInput | JoinConditionInput[],
    on?: JoinConditionInput | JoinConditionInput[]
  ): QueryBuilder<Schema, JoinResultState<State, TableName, Alias>> {
    return this.applyJoin<TableName, Alias>('LEFT', table, leftColumnOrKeys, rightColumnOrAlias, aliasOrOn, on);
  }

  /** ClickHouse LEFT ANY JOIN takes at most one matching right row per left row. */
  leftAnyJoin<TableName extends JoinableTable<State>, Alias extends string | undefined = undefined>(
    table: TableName,
    keys: JoinKeyPairs<State, NoInfer<TableName>>,
    alias?: JoinAliasArg<State, TableName, Alias>,
    on?: JoinConditionInput | JoinConditionInput[]
  ): QueryBuilder<Schema, JoinResultState<State, TableName, Alias>>;
  leftAnyJoin<TableName extends JoinableTable<State>, Alias extends string | undefined = undefined>(
    table: TableName,
    leftColumn: keyof BaseRow<State>,
    rightColumn: JoinRightColumn<State, TableName>,
    alias?: JoinAliasArg<State, TableName, Alias>,
    on?: JoinConditionInput | JoinConditionInput[]
  ): QueryBuilder<Schema, JoinResultState<State, TableName, Alias>>;
  leftAnyJoin<TableName extends JoinableTable<State>, Alias extends string | undefined = undefined>(
    table: TableName,
    leftColumnOrKeys: keyof BaseRow<State> | JoinKeyPairs<State, TableName>,
    rightColumnOrAlias?: JoinRightColumn<State, TableName> | JoinAliasArg<State, TableName, Alias>,
    aliasOrOn?: JoinAliasArg<State, TableName, Alias> | JoinConditionInput | JoinConditionInput[],
    on?: JoinConditionInput | JoinConditionInput[]
  ): QueryBuilder<Schema, JoinResultState<State, TableName, Alias>> {
    return this.applyJoin<TableName, Alias>('LEFT ANY', table, leftColumnOrKeys, rightColumnOrAlias, aliasOrOn, on);
  }

  rightJoin<TableName extends JoinableTable<State>, Alias extends string | undefined = undefined>(
    table: TableName,
    keys: JoinKeyPairs<State, NoInfer<TableName>>,
    alias?: JoinAliasArg<State, TableName, Alias>
  ): QueryBuilder<Schema, JoinResultState<State, TableName, Alias>>;
  rightJoin<TableName extends JoinableTable<State>, Alias extends string | undefined = undefined>(
    table: TableName,
    leftColumn: keyof BaseRow<State>,
    rightColumn: JoinRightColumn<State, TableName>,
    alias?: JoinAliasArg<State, TableName, Alias>
  ): QueryBuilder<Schema, JoinResultState<State, TableName, Alias>>;
  rightJoin<TableName extends JoinableTable<State>, Alias extends string | undefined = undefined>(
    table: TableName,
    leftColumnOrKeys: keyof BaseRow<State> | JoinKeyPairs<State, TableName>,
    rightColumnOrAlias?: JoinRightColumn<State, TableName> | JoinAliasArg<State, TableName, Alias>,
    alias?: JoinAliasArg<State, TableName, Alias>
  ): QueryBuilder<Schema, JoinResultState<State, TableName, Alias>> {
    return this.applyJoin<TableName, Alias>('RIGHT', table, leftColumnOrKeys, rightColumnOrAlias, alias);
  }

  fullJoin<TableName extends JoinableTable<State>, Alias extends string | undefined = undefined>(
    table: TableName,
    keys: JoinKeyPairs<State, NoInfer<TableName>>,
    alias?: JoinAliasArg<State, TableName, Alias>
  ): QueryBuilder<Schema, JoinResultState<State, TableName, Alias>>;
  fullJoin<TableName extends JoinableTable<State>, Alias extends string | undefined = undefined>(
    table: TableName,
    leftColumn: keyof BaseRow<State>,
    rightColumn: JoinRightColumn<State, TableName>,
    alias?: JoinAliasArg<State, TableName, Alias>
  ): QueryBuilder<Schema, JoinResultState<State, TableName, Alias>>;
  fullJoin<TableName extends JoinableTable<State>, Alias extends string | undefined = undefined>(
    table: TableName,
    leftColumnOrKeys: keyof BaseRow<State> | JoinKeyPairs<State, TableName>,
    rightColumnOrAlias?: JoinRightColumn<State, TableName> | JoinAliasArg<State, TableName, Alias>,
    alias?: JoinAliasArg<State, TableName, Alias>
  ): QueryBuilder<Schema, JoinResultState<State, TableName, Alias>> {
    return this.applyJoin<TableName, Alias>('FULL', table, leftColumnOrKeys, rightColumnOrAlias, alias);
  }

  private applyJoin<TableName extends JoinableTable<State>, Alias extends string | undefined = undefined>(
    type: JoinType,
    table: TableName,
    leftColumnOrKeys: keyof BaseRow<State> | JoinKeyPairs<State, TableName>,
    rightColumnOrAlias?: JoinRightColumn<State, TableName> | JoinAliasArg<State, TableName, Alias>,
    aliasOrOn?: JoinAliasArg<State, TableName, Alias> | JoinConditionInput | JoinConditionInput[],
    on?: JoinConditionInput | JoinConditionInput[],
  ): QueryBuilder<Schema, JoinResultState<State, TableName, Alias>> {
    type NextState = JoinResultState<State, TableName, Alias>;
    const args = normalizeJoinArguments(leftColumnOrKeys, rightColumnOrAlias, aliasOrOn, on);
    const nextAliases = (
      args.alias
        ? { ...this.state.aliases, [args.alias]: table }
        : this.state.aliases
    ) as NextState['aliases'];
    const nextState = this.withAliasesState<NextState>(nextAliases);
    const nextConfig = this.joins.addJoin(
      type,
      String(table),
      args.firstKey.leftColumn,
      args.firstKey.rightColumn,
      { alias: args.alias, on: args.on, additionalKeys: args.additionalKeys },
    );
    return this.transition<NextState>(nextState, nextConfig);
  }

  /**
   * @deprecated Prefer `getQueryNode()` for inspection or `toQueryNode()` for the
   * transformed query tree used during compilation.
   */
  getConfig() {
    return toLegacyQueryConfig(this.getQueryNode());
  }

  toQueryNode(): SelectQueryNode<State['output'], Schema> {
    return transformSelectQueryNode(
      this.query,
      this.queryTransforms as ReadonlyArray<QueryNodeTransform<State['output'], Schema>>,
    );
  }

  getQueryNode(): SelectQueryNode<State['output'], Schema> {
    return cloneSelectQueryNode(this.query);
  }

  static setJoinRelationships<S extends SchemaDefinition<S>>(
    relationships: JoinRelationships<S>
  ): void {
    this.relationships = relationships;
  }

  /**
   * Apply a predefined join relationship
   */
  withRelation<
    Path extends JoinPath<Schema, State['tables']>,
    Alias extends string | undefined = undefined
  >(
    path: Path,
    options?: Omit<JoinPathOptions, 'alias'> & { alias?: Alias }
  ): QueryBuilder<Schema, ApplyJoinPathState<Schema, State, Path, Alias>>;
  withRelation<
    Paths extends readonly [
      JoinPath<Schema, State['tables']>,
      ...JoinPath<Schema, string>[],
    ]
  >(
    paths: Paths & ValidJoinPathChain<Schema, State['tables'], Paths>,
    options?: Omit<JoinPathOptions, 'alias'>
  ): QueryBuilder<Schema, ApplyJoinPathChainState<Schema, State, Paths>>;
  withRelation(name: string, options?: JoinPathOptions): this;
  withRelation(
    nameOrPath: string | JoinPath<Schema> | readonly JoinPath<Schema>[],
    options?: JoinPathOptions
  ): QueryBuilder<Schema, any> {
    const next = this.cloneMutable();
    const { path, label } = resolveRelationPath(nameOrPath, QueryBuilder.relationships as JoinRelationships<Schema> | undefined);
    next.query = applyRelationPath(
      next.query,
      path,
      options,
      (currentQuery, joinPath, relationOptions) => {
        next.query = currentQuery;
        const type = options?.type || joinPath.type || 'INNER';
        const alias = relationOptions?.alias || joinPath.alias;
        const leftColumn = String(joinPath.leftColumn);
        const leftSource = String(joinPath.from);
        const table = String(joinPath.to);
        const rightColumn = `${table}.${joinPath.rightColumn}`;
        return next.joins.addJoin(type, table, leftColumn, rightColumn, { alias, leftSource });
      },
      label
    );
    return next;
  }
}

export type SelectQB<
  Schema extends SchemaDefinition<Schema>,
  Tables extends string,
  Output,
  BaseTable extends keyof Schema
> = QueryBuilder<Schema, BuilderState<Schema, Tables, Output, BaseTable, {}>>;

/**
 * Pass the generated `tables` to get a development warning when a query reads a
 * `ReplacingMergeTree` without `FINAL`, or filters a table by columns no index
 * covers. `allowFullScan` turns the second one off, everywhere or for the
 * tables you list. Set `identifierPolicy` to report or
 * reject table, column and alias names that are not valid identifiers.
 *
 * `onQuery` is called when each statement starts, and again when it completes or
 * fails. It receives the SQL without its bound values; see `QueryEvent`.
 */
export type CreateQueryBuilderConfig =
  | (ClickHouseAdapterConfig & {
    cache?: CacheConfig;
    adapter?: DatabaseAdapter;
    dialect?: SqlDialect;
    tables?: TableMetadataMap;
    identifierPolicy?: IdentifierPolicy;
    allowFullScan?: boolean | readonly string[];
    onQuery?: QueryEventHandler;
  })
  | {
    adapter: DatabaseAdapter;
    cache?: CacheConfig;
    dialect?: SqlDialect;
    tables?: TableMetadataMap;
    identifierPolicy?: IdentifierPolicy;
    allowFullScan?: boolean | readonly string[];
    onQuery?: QueryEventHandler;
  };

export function createQueryBuilder<
  Schema extends SchemaDefinition<Schema>,
  Defaults extends ColumnDefaults<Schema> = {}
>(
  config: CreateQueryBuilderConfig
) {
  const { tables, identifierPolicy, allowFullScan, onQuery, ...adapterConfig } = config;
  const { cache: cacheConfig, adapter, dialect } = config as {
    cache?: CacheConfig;
    adapter?: DatabaseAdapter;
    dialect?: SqlDialect;
  };
  const resolvedAdapter = adapter ?? createClickHouseAdapter(adapterConfig as ClickHouseAdapterConfig);
  const resolvedDialect = dialect ?? new ClickHouseDialect();
  const namespace = cacheConfig?.namespace || resolvedAdapter.namespace || resolvedAdapter.name;
  const { runtime, cacheController } = initializeCacheRuntime(cacheConfig, namespace);
  runtime.checkMissingFinal = createMissingFinalChecker(
    tables,
    'clickhouse_settings' in config ? config.clickhouse_settings : undefined,
  );
  runtime.checkFullScan = createFullScanChecker(tables, allowFullScan);
  runtime.checkIdentifiers = createIdentifierChecker(identifierPolicy);
  runtime.onQuery = onQuery;
  const rootScope = new CteScope<Schema>({
    runtime,
    adapter: resolvedAdapter,
    dialect: resolvedDialect,
  });

  const runPositional = async <TResult = any>(
    sql: string,
    params: unknown[] = [],
    options?: QueryExecutionOptions
  ): Promise<TResult[]> => observeStatement(
    onQuery, sql, options?.queryId,
    () => resolvedAdapter.query<TResult>(sql, params, options),
  );
  const streamPositional = async <TResult = any>(
    sql: string,
    params: unknown[] = [],
    options?: QueryExecutionOptions
  ): Promise<ReadableStream<TResult[]>> => {
    if (!resolvedAdapter.stream) {
      throw new Error(`Streaming is not supported by adapter "${resolvedAdapter.name}".`);
    }
    const open = resolvedAdapter.stream.bind(resolvedAdapter);
    return observeStatement(onQuery, sql, options?.queryId, () => open<TResult>(sql, params, options));
  };
  const streamArrowPositional = async (
    sql: string,
    params: unknown[] = [],
    options?: QueryExecutionOptions
  ): Promise<ReadableStream<Uint8Array>> => {
    if (!resolvedAdapter.streamArrow) {
      throw new Error(`Arrow streaming is not supported by adapter "${resolvedAdapter.name}".`);
    }
    const open = resolvedAdapter.streamArrow.bind(resolvedAdapter);
    return observeStatement(onQuery, sql, options?.queryId, () => open(sql, params, options));
  };

  const startTable = <TableName extends Extract<keyof Schema, string>>(
    tableName: TableName,
    tableRuntime: QueryRuntimeContext,
  ): SelectQB<Schema, TableName, InitialState<Schema, TableName>['output'], TableName> => {
    const state = {
      schema: {} as Schema,
      tables: tableName,
      output: {} as InitialState<Schema, TableName>['output'],
      baseTable: tableName,
      base: {} as Schema[TableName],
      aliases: {} as Partial<Record<string, keyof Schema>>,
      scalars: {} as InitialState<Schema, TableName>['scalars']
    } as InitialState<Schema, TableName>;

    return new QueryBuilder<Schema, typeof state>(
      tableName as string,
      state,
      tableRuntime,
      resolvedAdapter,
      resolvedDialect,
    );
  };
  const plannerRuntime = { ...runtime, checkIdentifiers: undefined };
  const table = <TableName extends Extract<keyof Schema, string>>(tableName: TableName) => {
    runtime.checkIdentifiers?.('table', tableName);
    return startTable(tableName, runtime);
  };
  function datasetTable<TableName extends Extract<keyof Schema, string>>(
    this: unknown,
    source: TableName,
  ): SelectQB<Schema, TableName, InitialState<Schema, TableName>['output'], TableName> {
    const factory = this as { table: typeof table } | undefined;
    return factory && factory.table !== table ? factory.table(source) : startTable(source, plannerRuntime);
  }

  return {
    cache: cacheController,
    /**
     * How `@hypequery/datasets` runs the SQL it plans around a builder. Values
     * follow the adapter's `parameterBinding`. Not for application code: use
     * `db.query(compiled\`...\`)`.
     */
    datasetStatements: {
      query: runPositional,
      stream: streamPositional,
      streamArrow: streamArrowPositional,
    },
    /**
     * `table()` for the queries `@hypequery/datasets` plans, whose columns may
     * be SQL expressions from a dataset definition. Present only with an
     * `identifierPolicy`, which would report them. On a wrapper that replaces
     * `table()`, it calls that `table()`, so a filter added there still applies.
     * Not for application code.
     */
    datasetTable: identifierPolicy
      ? datasetTable
      : undefined,
    adapter: resolvedAdapter,
    dialect: resolvedDialect,
    /**
     * Declares a CTE before the query has a source, so the query can read from
     * it. Use `db.table('x').withCTE(...)` when the CTE is only joined in.
     *
     * @example
     * ```ts
     * const rows = await db
     *   .withCTE('active_users', db.table('users').select(['id']).where('status', 'eq', 'active'))
     *   .table('active_users')
     *   .select(['id'])
     *   .execute();
     * ```
     */
    withCTE: rootScope.withCTE.bind(rootScope),
    /**
     * Declares a recursive CTE and renders the clause as `WITH RECURSIVE`.
     * See {@link CteScope.withRecursiveCTE}.
     */
    withRecursiveCTE: rootScope.withRecursiveCTE.bind(rootScope),
    /**
     * Runs a compiled statement and returns its rows. Values are sent as
     * ClickHouse query parameters, never as SQL text. Failures are thrown as
     * `HypequeryError` with a stable `code`.
     *
     * @example
     * ```ts
     * const rows = await db.query<{ id: string }>(compiled`
     *   SELECT id FROM events WHERE account_id = ${param('UInt64', accountId)}
     * `);
     * const same = await db.query(db.table('events').where('account_id', 'eq', accountId).compile());
     * ```
     */
    async query<TResult = any>(statement: CompiledStatement, options?: QueryExecutionOptions): Promise<TResult[]> {
      return observeStatement(onQuery, statement?.sql, options?.queryId, () =>
        queryStatement<TResult>(resolvedAdapter, statement, options));
    },
    /** Streams a compiled statement's rows in batches. See {@link QueryBuilder.stream}. */
    async stream<TResult = any>(
      statement: CompiledStatement,
      options?: QueryExecutionOptions
    ): Promise<ReadableStream<TResult[]>> {
      return observeStatement(onQuery, statement?.sql, options?.queryId, () =>
        streamStatement<TResult>(resolvedAdapter, statement, options));
    },
    /**
     * Streams a compiled statement's result as Arrow IPC stream bytes. Leave
     * out a `FORMAT` clause. See {@link QueryBuilder.streamArrow}.
     */
    async streamArrow(
      statement: CompiledStatement,
      options?: QueryExecutionOptions
    ): Promise<ReadableStream<Uint8Array>> {
      return observeStatement(onQuery, statement?.sql, options?.queryId, () =>
        streamArrowStatement(resolvedAdapter, statement, options));
    },
    /**
     * Runs a statement that returns no rows: DDL, `SYSTEM`, `OPTIMIZE`,
     * `KILL QUERY`, and so on.
     *
     * @example
     * ```ts
     * await db.command(compiled`OPTIMIZE TABLE events FINAL`);
     * ```
     */
    async command(statement: CompiledStatement, options?: QueryExecutionOptions) {
      return observeStatement(onQuery, statement?.sql, options?.queryId, () =>
        commandStatement(resolvedAdapter, statement, options));
    },
    /**
     * Runs SQL with positional `?` placeholders.
     *
     * @deprecated Values are rendered into the SQL text unless the adapter uses
     * `parameterBinding: 'server'`. Use `db.query(compiled\`...\`)` for queries
     * and `db.command(...)` for DDL. Removed in 3.0.
     */
    rawQuery: runPositional,
    /**
     * Streams a raw statement's rows in batches. See {@link QueryBuilder.stream}.
     *
     * @deprecated Use `db.stream(compiled\`...\`)`. Removed in 3.0.
     */
    rawStream: streamPositional,
    /**
     * Streams a raw statement's result as Arrow IPC stream bytes. Leave out a
     * `FORMAT` clause: the adapter appends `FORMAT ArrowStream` itself, after
     * dropping a trailing `;` or comment; ClickHouse rejects a statement that
     * already has another `FORMAT` clause. See {@link QueryBuilder.streamArrow}.
     *
     * @deprecated Use `db.streamArrow(compiled\`...\`)`. Removed in 3.0.
     */
    rawArrowStream: streamArrowPositional,
    /**
     * Closes the underlying connection pool for graceful shutdown. A client
     * passed in through config is closed too, and the builder must not be used
     * afterwards.
     */
    async close(): Promise<void> {
      await resolvedAdapter.close?.();
    },
    /**
     * Starts a type-safe insert into the given table.
     *
     * Row shapes are derived from the schema: `Nullable(...)` columns are
     * optional, every other column is required. Pass the generated
     * `IntrospectedColumnDefaults` as the second type argument of
     * `createQueryBuilder` to also make `DEFAULT` columns optional and reject
     * `MATERIALIZED` and `ALIAS` columns.
     *
     * @example
     * ```ts
     * await db.insert('events')
     *   .values([{ id: 1, name: 'signup', created_at: new Date() }])
     *   .execute();
     * ```
     */
    insert<TableName extends Extract<keyof Schema, string>>(
      tableName: TableName
    ): InsertQB<Schema, TableName, Defaults> {
      const state = {
        schema: {} as Schema,
        table: tableName,
        row: {} as InitialInsertState<Schema, TableName, Defaults>['row'],
      } as InitialInsertState<Schema, TableName, Defaults>;

      return new InsertBuilder<Schema, InitialInsertState<Schema, TableName, Defaults>>(
        tableName,
        state,
        resolvedAdapter,
        undefined,
        onQuery,
      );
    },
    table,
    /**
     * Starts a type-safe query whose source is another select query.
     * Only columns produced by the subquery are visible to the outer query.
     *
     * @example
     * ```ts
     * const totals = db.table('orders')
     *   .select(['customer_id'])
     *   .sum('amount', 'total_amount')
     *   .groupBy('customer_id');
     *
     * const query = db.from(totals)
     *   .select(['customer_id', 'total_amount']);
     * ```
     */
    from<SubqueryState extends BuilderState<Schema, string, any, keyof Schema, any, any, any>>(
      subquery: QueryBuilder<Schema, SubqueryState>
    ): QueryBuilder<Schema, FromSubqueryState<Schema, SubqueryState>> {
      type NextState = FromSubqueryState<Schema, SubqueryState>;
      const subqueryNode = subquery.toQueryNode();
      const state: NextState = {
        schema: {} as Schema,
        tables: SUBQUERY_SOURCE_TABLE,
        output: {} as SubqueryState['output'],
        baseTable: subquery.getBaseTable(),
        base: {} as SubqueryState['output'],
        aliases: {},
        scalars: {},
        ctes: {},
      };

      const builder = new QueryBuilder<Schema, NextState>(
        subquery.getTableName(),
        state,
        runtime,
        resolvedAdapter,
        resolvedDialect,
        {
          kind: 'subquery',
          query: subqueryNode,
        },
      );

      return subqueryNode.settings
        ? builder.settings(subqueryNode.settings)
        : builder;
    }
  };
}

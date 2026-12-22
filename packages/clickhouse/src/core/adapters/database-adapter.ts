import type { InsertResult } from '@clickhouse/client';
import type { ClickHouseSettings } from '../../types/clickhouse-settings.js';
import type { CompiledStatement } from '../compiled/compiled-statement.js';

export interface QueryExecutionOptions {
  clickhouseSettings?: ClickHouseSettings;
  queryId?: string;
  abortSignal?: AbortSignal;
}

export interface InsertExecutionOptions {
  clickhouseSettings?: ClickHouseSettings;
  queryId?: string;
  abortSignal?: AbortSignal;
  /** Explicit column subset; adapters must preserve it so omitted columns take table DEFAULTs. */
  columns?: string[];
}

export interface InsertResultSummary {
  /** Empty when no request was sent or the backing engine does not provide query IDs. */
  queryId: string;
  executed: boolean;
  /** Server-side insert summary when the client provides one (e.g. written_rows). */
  summary?: InsertResult['summary'];
}

export interface CommandResultSummary {
  /** Empty when the backing engine does not provide query IDs. */
  queryId: string;
}

/**
 * Executes SQL for a query builder.
 *
 * The positional members (`query`, `stream`, `streamArrow`, `render`) take SQL
 * with `?` placeholders and a value array, and are the stable 2.x contract.
 *
 * The `*Compiled` members and `command` are the optional compiled-statement
 * capabilities: they take a {@link CompiledStatement} whose values must be
 * sent separately from the SQL (ClickHouse `query_params`, or an engine's own
 * binding API). Callers fall back to the positional members when an adapter
 * does not implement them. `toCompiledStatement()` converts a positional call
 * into a compiled statement for adapters that want to bind natively.
 */
export interface DatabaseAdapter {
  readonly name: string;
  readonly namespace?: string;
  query<T>(sql: string, params?: unknown[], options?: QueryExecutionOptions): Promise<T[]>;
  /** Releases connections held by the adapter. Callers must not reuse it afterwards. */
  close?(): Promise<void>;
  stream?<T>(sql: string, params?: unknown[], options?: QueryExecutionOptions): Promise<ReadableStream<T[]>>;
  /**
   * Streams the result as Arrow IPC stream bytes (ClickHouse `ArrowStream`),
   * for any Arrow reader to decode. Optional: callers reject with a clear error
   * on adapters without it.
   */
  streamArrow?(sql: string, params?: unknown[], options?: QueryExecutionOptions): Promise<ReadableStream<Uint8Array>>;
  /**
   * Inserts rows that have already been normalized for JSONEachRow-compatible
   * execution. The executor filters explicit empty batches before calling the
   * adapter. When `options.columns` is present, omitted table columns must be
   * left for the engine to fill via DEFAULT or Nullable semantics.
   */
  insert?<T extends Record<string, unknown>>(
    table: string,
    rows: T[],
    options?: InsertExecutionOptions
  ): Promise<InsertResultSummary>;
  render?(sql: string, params?: unknown[]): string;
  /** Runs a compiled query and returns its rows. Values must not be written into the SQL. */
  queryCompiled?<T>(statement: CompiledStatement, options?: QueryExecutionOptions): Promise<T[]>;
  /** Streams a compiled query's rows in batches. */
  streamCompiled?<T>(statement: CompiledStatement, options?: QueryExecutionOptions): Promise<ReadableStream<T[]>>;
  /** Streams a compiled query's result as Arrow IPC stream bytes. */
  streamArrowCompiled?(statement: CompiledStatement, options?: QueryExecutionOptions): Promise<ReadableStream<Uint8Array>>;
  /** Runs a compiled command (DDL, `SYSTEM`, `OPTIMIZE`, …) that returns no rows. */
  command?(statement: CompiledStatement, options?: QueryExecutionOptions): Promise<CommandResultSummary>;
}

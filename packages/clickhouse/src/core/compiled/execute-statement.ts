import type { ClickHouseSettings } from '../../types/clickhouse-settings.js';
import type {
  CommandResultSummary,
  DatabaseAdapter,
  QueryExecutionOptions,
} from '../adapters/database-adapter.js';
import { HypequeryError, toHypequeryError } from '../errors/hypequery-error.js';
import { withHypequeryStreamErrors } from '../errors/stream-errors.js';
import { isCompiledStatement, type CompiledStatement } from './compiled-statement.js';
import { toPositionalStatement } from './to-positional.js';

function assertStatement(statement: unknown, method: string): asserts statement is CompiledStatement {
  if (!isCompiledStatement(statement)) {
    throw new HypequeryError(
      'UNSUPPORTED',
      `${method}() takes a compiled statement. Build one with compiled\`...\` or builder.compile(); use rawQuery() for SQL with ? placeholders.`,
    );
  }
}

/** Statement settings first, so per-call settings win. */
function withStatementSettings(
  statement: CompiledStatement,
  options: QueryExecutionOptions | undefined,
): QueryExecutionOptions | undefined {
  if (!statement.settings) return options;
  const clickhouseSettings = { ...statement.settings, ...options?.clickhouseSettings } as ClickHouseSettings;
  return { ...options, clickhouseSettings };
}

async function run<T>(send: () => Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  try {
    return await send();
  } catch (error) {
    throw toHypequeryError(error, signal);
  }
}

export function queryStatement<T>(
  adapter: DatabaseAdapter,
  statement: CompiledStatement,
  options?: QueryExecutionOptions,
): Promise<T[]> {
  assertStatement(statement, 'query');
  const merged = withStatementSettings(statement, options);
  return run(() => {
    if (adapter.queryCompiled) return adapter.queryCompiled<T>(statement, merged);
    const { sql, parameters } = toPositionalStatement(statement);
    return adapter.query<T>(sql, parameters, merged);
  }, merged?.abortSignal);
}

export function streamStatement<T>(
  adapter: DatabaseAdapter,
  statement: CompiledStatement,
  options?: QueryExecutionOptions,
): Promise<ReadableStream<T[]>> {
  assertStatement(statement, 'stream');
  const merged = withStatementSettings(statement, options);
  return run(async () => {
    if (adapter.streamCompiled) {
      return withHypequeryStreamErrors(await adapter.streamCompiled<T>(statement, merged), merged?.abortSignal);
    }
    if (!adapter.stream) {
      throw new HypequeryError('UNSUPPORTED', `Streaming is not supported by adapter "${adapter.name}".`);
    }
    const { sql, parameters } = toPositionalStatement(statement);
    return withHypequeryStreamErrors(await adapter.stream<T>(sql, parameters, merged), merged?.abortSignal);
  }, merged?.abortSignal);
}

export function streamArrowStatement(
  adapter: DatabaseAdapter,
  statement: CompiledStatement,
  options?: QueryExecutionOptions,
): Promise<ReadableStream<Uint8Array>> {
  assertStatement(statement, 'streamArrow');
  const merged = withStatementSettings(statement, options);
  return run(async () => {
    if (adapter.streamArrowCompiled) {
      return withHypequeryStreamErrors(await adapter.streamArrowCompiled(statement, merged), merged?.abortSignal);
    }
    if (!adapter.streamArrow) {
      throw new HypequeryError('UNSUPPORTED', `Arrow streaming is not supported by adapter "${adapter.name}".`);
    }
    const { sql, parameters } = toPositionalStatement(statement);
    return withHypequeryStreamErrors(await adapter.streamArrow(sql, parameters, merged), merged?.abortSignal);
  }, merged?.abortSignal);
}

/**
 * Runs a statement that returns no rows. Adapters without `command()` get it
 * through their positional `query()`, which is how `rawQuery()` ran DDL.
 */
export function commandStatement(
  adapter: DatabaseAdapter,
  statement: CompiledStatement,
  options?: QueryExecutionOptions,
): Promise<CommandResultSummary> {
  assertStatement(statement, 'command');
  const command: CompiledStatement = statement.operation === 'command'
    ? statement
    : { ...statement, operation: 'command' };
  const merged = withStatementSettings(command, options);
  return run(async () => {
    if (adapter.command) return adapter.command(command, merged);
    const { sql, parameters } = toPositionalStatement(command);
    await adapter.query(sql, parameters, merged);
    return { queryId: merged?.queryId ?? '' };
  }, merged?.abortSignal);
}

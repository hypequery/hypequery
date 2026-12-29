import type { DatasetStatementRunner, QueryBuilderFactoryLike, QueryBuilderLike } from '../query-builder-protocol.js';
import type { StatementCostCollector } from './query-cost.js';

type Rows = Record<string, unknown>[];

interface RawStatement {
  readonly sql: string;
  readonly parameters: readonly unknown[];
}

/**
 * What a compiled semantic query runs as: the builder itself, which keeps the
 * settings it carries, or a raw statement whose SQL already pins its own.
 */
export type StatementTarget =
  | { kind: 'builder'; builder: QueryBuilderLike }
  | { kind: 'raw'; statement: RawStatement };

/** One compiled query, runnable as a whole result or as a stream. */
export interface StatementRunner {
  execute(): Promise<Rows>;
  stream(): Promise<ReadableStream<Rows>>;
  streamArrow(): Promise<ReadableStream<Uint8Array>>;
}

export interface StatementRunnerOptions {
  abortSignal?: AbortSignal;
  /** Raw statements that must succeed, in order, before the query runs. */
  preflight?: readonly RawStatement[];
  /** Collects what each statement of `execute()` cost. */
  costs?: StatementCostCollector;
}

/**
 * The factory's `raw*` methods, or its `datasetStatements` when it has none.
 * `raw*` comes first so a factory that overrides `rawQuery`, for logging say,
 * keeps seeing every statement.
 */
function factoryStatements(factory: QueryBuilderFactoryLike): DatasetStatementRunner {
  if (typeof factory.rawQuery !== 'function') {
    if (factory.datasetStatements) return factory.datasetStatements;
    throw new Error('This query needs a query builder factory with datasetStatements or rawQuery().');
  }
  return {
    query: (sql, params, options) => factory.rawQuery(sql, params, options),
    stream: factory.rawStream && ((sql, params, options) => factory.rawStream!(sql, params, options)),
    streamArrow: factory.rawArrowStream && ((sql, params, options) => factory.rawArrowStream!(sql, params, options)),
  };
}

export function statementRunner(
  factory: QueryBuilderFactoryLike,
  target: StatementTarget,
  options: StatementRunnerOptions = {},
): StatementRunner {
  const { abortSignal, preflight = [], costs } = options;
  const statementOptions = () => (costs ? { abortSignal, onStatistics: costs.statement() } : { abortSignal });
  const run = async <T>(open: () => Promise<T>): Promise<T> => {
    for (const statement of preflight) {
      await factoryStatements(factory).query(statement.sql, [...statement.parameters], statementOptions());
    }
    return open();
  };

  if (target.kind === 'builder') {
    const { builder } = target;
    return {
      execute: () => run(() => builder.execute(statementOptions())),
      stream: () => run(() => {
        if (!builder.stream) throw unsupported('stream()', 'query builder');
        return builder.stream({ abortSignal });
      }),
      streamArrow: () => run(() => {
        if (!builder.streamArrow) throw unsupported('streamArrow()', 'query builder');
        return builder.streamArrow({ abortSignal });
      }),
    };
  }

  const { sql } = target.statement;
  const parameters = () => [...target.statement.parameters];
  return {
    execute: () => run(() => factoryStatements(factory).query(sql, parameters(), statementOptions())),
    stream: () => run(() => {
      const statements = factoryStatements(factory);
      if (!statements.stream) throw unsupported('rawStream()', 'query builder factory');
      return statements.stream(sql, parameters(), { abortSignal });
    }),
    streamArrow: () => run(() => {
      const statements = factoryStatements(factory);
      if (!statements.streamArrow) throw unsupported('rawArrowStream()', 'query builder factory');
      return statements.streamArrow(sql, parameters(), { abortSignal });
    }),
  };
}

function unsupported(method: string, owner: string): Error {
  return new Error(
    `Streaming this query needs a ${owner} with ${method}; @hypequery/clickhouse provides it from 2.15.0.`,
  );
}

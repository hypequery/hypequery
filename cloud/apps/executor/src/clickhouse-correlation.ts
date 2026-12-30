import { AsyncLocalStorage } from "node:async_hooks";
import { SpanKind, SpanStatusCode } from "@opentelemetry/api";
import type {
  CompiledStatement,
  DatabaseAdapter,
  QueryExecutionOptions,
} from "@hypequery/clickhouse";
import { failureCode, shouldRetry } from "./clickhouse-retry.js";
import { writeOperationalLog } from "./operational-logs.js";
import { TELEMETRY_ATTRIBUTES, executorInstruments, executorTracer } from "./telemetry.js";

/**
 * Correlates every ClickHouse query with the app request that caused it.
 *
 * Each query an invocation sends carries `query_id = <requestId>:<n>`, so
 * `system.query_log` (and `KILL QUERY`) can be joined to the request log and
 * the trace: `WHERE startsWith(query_id, '<requestId>:')`. A query id is an
 * HTTP parameter rather than a setting, so `readonly = 1` users accept it,
 * which `log_comment` would not.
 *
 * Pools and catalogs are cached across invocations, so the request id cannot be
 * bound when the adapter is built. It is read from async context instead.
 */
interface QueryCorrelation extends QueryBudget {
  readonly requestId: string;
  sequence: number;
}

/**
 * One invocation's time budget, read by every query it sends. Both are
 * absent for a connection with the default limit, so its queries carry
 * exactly the pool's settings, as before.
 */
export interface QueryBudget {
  /** When the invocation's deadline passes (epoch ms): no retry is sent past it. */
  readonly deadlineAt?: number;
  /** Sent as `max_execution_time`, replacing the pool's, when the deadline isn't the default. */
  readonly maxExecutionSeconds?: number;
}

const correlation = new AsyncLocalStorage<QueryCorrelation>();

/** Runs `fn` with every ClickHouse query it causes tagged with `requestId`. */
export function withClickHouseQueryCorrelation<T>(
  requestId: string,
  fn: () => Promise<T>,
  budget: QueryBudget = {},
) {
  return correlation.run({ requestId, sequence: 0, ...budget }, fn);
}

function nextQueryId(): string | undefined {
  const current = correlation.getStore();
  if (!current) return undefined;
  current.sequence += 1;
  return `${current.requestId}:${current.sequence}`;
}

function outcomeOf(error: unknown, signal: AbortSignal | undefined) {
  if (signal?.aborted || (error instanceof Error && error.name === "AbortError")) {
    return "cancelled";
  }
  return "error";
}

async function measured<T>(
  options: QueryExecutionOptions | undefined,
  run: (options: QueryExecutionOptions) => Promise<T>,
  retry = false,
): Promise<T> {
  const queryId = options?.queryId ?? nextQueryId();
  const requestId = correlation.getStore()?.requestId;
  const startedAt = performance.now();
  const span = executorTracer().startSpan("clickhouse.query", {
    kind: SpanKind.CLIENT,
    attributes: {
      [TELEMETRY_ATTRIBUTES.dbSystem]: "clickhouse",
      ...(queryId ? { [TELEMETRY_ATTRIBUTES.queryId]: queryId } : {}),
      ...(requestId ? { [TELEMETRY_ATTRIBUTES.requestId]: requestId } : {}),
      ...(retry ? { [TELEMETRY_ATTRIBUTES.retry]: true } : {}),
    },
  });
  let outcome = "success";
  try {
    return await run({ ...options, ...(queryId ? { queryId } : {}) });
  } catch (error) {
    outcome = outcomeOf(error, options?.abortSignal);
    // Never the message: ClickHouse errors quote the SQL that failed.
    span.setStatus({ code: SpanStatusCode.ERROR });
    span.setAttribute("error.type", error instanceof Error ? error.name : "unknown");
    throw error;
  } finally {
    span.setAttribute(TELEMETRY_ATTRIBUTES.outcome, outcome);
    span.end();
    executorInstruments().clickHouseQueryDuration.record((performance.now() - startedAt) / 1_000, {
      [TELEMETRY_ATTRIBUTES.outcome]: outcome,
    });
  }
}

export interface CorrelationOptions {
  /**
   * Whether the pool's user accepts per-query settings: false for a
   * `readonly = 1` user, which refuses any that differ from its profile, so
   * no `max_execution_time` is added to its queries.
   */
  readonly acceptsSettings?: boolean;
  /** Called before a retry, so it opens a fresh connection (closes idle sockets). */
  readonly freshConnection?: () => void;
  /** Injected in tests. */
  readonly now?: () => number;
}

/**
 * One query through the wrapper: the invocation's `max_execution_time` added
 * when its deadline isn't the default, then sent, and sent once more if it
 * failed before ClickHouse returned anything (`clickhouse-retry.ts`). Each
 * attempt is its own span with its own query id.
 */
async function sent<T>(
  options: QueryExecutionOptions | undefined,
  run: (options: QueryExecutionOptions) => Promise<T>,
  correlationOptions: CorrelationOptions,
): Promise<T> {
  const budget = correlation.getStore();
  const withBudget: QueryExecutionOptions | undefined =
    correlationOptions.acceptsSettings && budget?.maxExecutionSeconds !== undefined
      ? {
          ...options,
          clickhouseSettings: {
            ...options?.clickhouseSettings,
            max_execution_time: budget.maxExecutionSeconds,
          },
        }
      : options;
  try {
    return await measured(withBudget, run);
  } catch (error) {
    const now = (correlationOptions.now ?? Date.now)();
    if (!shouldRetry(error, options?.abortSignal, budget?.deadlineAt, now)) throw error;
    writeOperationalLog("warn", "Executor retried a ClickHouse query nothing came back from.", {
      event: "executor_clickhouse_retry",
      ...(budget ? { requestId: budget.requestId } : {}),
      // Node's socket code only: never the message, which can name the host.
      code: failureCode(error),
    });
    correlationOptions.freshConnection?.();
    // A new query id: the first attempt may still be running on ClickHouse.
    const { queryId, ...rest } = withBudget ?? {};
    return measured(
      queryId === undefined ? rest : { ...rest, queryId: `${queryId}:retry` },
      run,
      true,
    );
  }
}

/**
 * Wraps a query builder's adapter so each query is traced, timed, and tagged
 * with the invocation's query id, carries the invocation's time limit, and is
 * retried once if ClickHouse never answered it. This is the one point every
 * semantic and event query passes through, as positional SQL or as a compiled
 * statement whose values travel as query parameters. The SQL and its parameters
 * pass through untouched and are never recorded.
 */
export function correlateClickHouseQueries(
  adapter: DatabaseAdapter,
  correlationOptions: CorrelationOptions = {},
): DatabaseAdapter {
  const { stream, queryCompiled, streamCompiled, streamArrowCompiled, close, render, insert } =
    adapter;
  return Object.freeze({
    name: adapter.name,
    ...(adapter.namespace === undefined ? {} : { namespace: adapter.namespace }),
    query: <T>(sql: string, params?: unknown[], options?: QueryExecutionOptions) =>
      sent(options, (correlated) => adapter.query<T>(sql, params, correlated), correlationOptions),
    ...(stream
      ? {
          // Retried only while opening: once the stream exists, ClickHouse answered.
          stream: <T>(sql: string, params?: unknown[], options?: QueryExecutionOptions) =>
            sent(
              options,
              (correlated) => stream.call(adapter, sql, params, correlated),
              correlationOptions,
            ) as Promise<ReadableStream<T[]>>,
        }
      : {}),
    ...(queryCompiled
      ? {
          queryCompiled: <T>(statement: CompiledStatement, options?: QueryExecutionOptions) =>
            sent(
              options,
              (correlated) => queryCompiled.call(adapter, statement, correlated),
              correlationOptions,
            ) as Promise<T[]>,
        }
      : {}),
    ...(streamCompiled
      ? {
          streamCompiled: <T>(statement: CompiledStatement, options?: QueryExecutionOptions) =>
            sent(
              options,
              (correlated) => streamCompiled.call(adapter, statement, correlated),
              correlationOptions,
            ) as Promise<ReadableStream<T[]>>,
        }
      : {}),
    ...(streamArrowCompiled
      ? {
          streamArrowCompiled: (statement: CompiledStatement, options?: QueryExecutionOptions) =>
            sent(
              options,
              (correlated) => streamArrowCompiled.call(adapter, statement, correlated),
              correlationOptions,
            ),
        }
      : {}),
    ...(close ? { close: () => close.call(adapter) } : {}),
    ...(render
      ? { render: (sql: string, params?: unknown[]) => render.call(adapter, sql, params) }
      : {}),
    ...(insert ? { insert: insert.bind(adapter) } : {}),
  });
}

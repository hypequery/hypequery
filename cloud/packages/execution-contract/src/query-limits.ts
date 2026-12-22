/**
 * Per-query ClickHouse resource limits.
 *
 * Admission bounds how many queries run; these bound what one query may cost.
 * Without them a single expensive call can hold unbounded threads and memory
 * on the customer's ClickHouse until the gateway gives up. They are safety
 * limits, configured per executor, and deliberately separate from commercial
 * plan quotas.
 *
 * Shared with the app's connection test, which judges a `readonly = 1` user's
 * profile against the same defaults: such a user cannot accept the executor's
 * per-query settings, so its profile is the only place these limits can live.
 */
export interface QueryLimits {
  /** Below the executor's 30s deadline, so ClickHouse stops first and says why. */
  readonly maxExecutionSeconds: number;
  readonly maxThreads: number;
  readonly maxMemoryBytes: number;
  /** Above the protocol's 10,000-row maximum, with room for a pagination probe. */
  readonly maxResultRows: number;
  readonly maxResultBytes: number;
}

export const DEFAULT_QUERY_LIMITS: QueryLimits = Object.freeze({
  maxExecutionSeconds: 25,
  maxThreads: 8,
  maxMemoryBytes: 4 * 1024 ** 3,
  maxResultRows: 20_000,
  maxResultBytes: 64 * 1024 ** 2,
});

/** The protocol's largest page plus one row, so the next-page check still fits. */
export const MIN_RESULT_ROWS_LIMIT = 10_001;

/**
 * A connection's maximum query time (decision 0017 as amended), in
 * seconds: how long one query may run before the executor gives up on it.
 * Optional on the connection; unset means the default, which is today's
 * behaviour (`max_execution_time` 25 s inside a 30 s executor deadline).
 */
export const DEFAULT_MAX_QUERY_SECONDS = 30;
export const MIN_MAX_QUERY_SECONDS = 30;
export const MAX_MAX_QUERY_SECONDS = 300;

/**
 * ClickHouse is told to stop this long before the executor's deadline, so it
 * stops the query first and says why rather than being cut off blind.
 */
export const CLICKHOUSE_STOP_MARGIN_SECONDS = 5;

/**
 * The longest deadline a request may ask for (`timeoutMs` on the envelope).
 * Dashboard tiles load in the background, so they ask for this; chat and the
 * API keep the connection's own limit.
 */
export const MAX_REQUESTED_TIMEOUT_MS = 120_000;
export const MIN_REQUESTED_TIMEOUT_MS = 1_000;

/** Whether a stored maximum query time is one the app accepts: whole seconds, 30 to 300. */
export function isMaxQuerySeconds(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isSafeInteger(value) &&
    value >= MIN_MAX_QUERY_SECONDS &&
    value <= MAX_MAX_QUERY_SECONDS
  );
}

/**
 * How long one execution may run, in milliseconds: the connection's maximum
 * query time (the default when unset or invalid), or the request's own
 * `timeoutMs` when that is longer. A request never shortens it.
 */
export function executionDeadlineMs(
  maxQuerySeconds: number | null | undefined,
  requestedTimeoutMs?: number,
): number {
  const connection =
    (isMaxQuerySeconds(maxQuerySeconds) ? maxQuerySeconds : DEFAULT_MAX_QUERY_SECONDS) * 1_000;
  const requested =
    typeof requestedTimeoutMs === "number" &&
    Number.isSafeInteger(requestedTimeoutMs) &&
    requestedTimeoutMs <= MAX_REQUESTED_TIMEOUT_MS
      ? requestedTimeoutMs
      : 0;
  return Math.max(connection, requested);
}

/** ClickHouse's `max_execution_time` for a deadline: a few seconds inside it. */
export function maxExecutionSecondsFor(deadlineMs: number): number {
  return Math.max(1, Math.floor(deadlineMs / 1_000) - CLICKHOUSE_STOP_MARGIN_SECONDS);
}

/** The ClickHouse settings every executor query carries. `throw`, never truncate. */
export function queryLimitSettings(limits: QueryLimits) {
  return Object.freeze({
    max_execution_time: limits.maxExecutionSeconds,
    timeout_overflow_mode: "throw",
    max_threads: limits.maxThreads,
    max_memory_usage: String(limits.maxMemoryBytes),
    max_result_rows: String(limits.maxResultRows),
    max_result_bytes: String(limits.maxResultBytes),
    result_overflow_mode: "throw",
  } as const);
}

/**
 * A ClickHouse user's effective `readonly` level, which decides the settings
 * the app may send. `readonly = 1` refuses any per-query setting that differs
 * from the user's profile, so such a user gets none and its profile is the
 * only limit in force.
 */
export type ReadonlyLevel = 0 | 1 | 2;

/**
 * Sent with every query the app runs on a customer's ClickHouse, so a cancelled
 * query stops there and not only in the app.
 *
 * Aborting the HTTP request is not enough on its own. ClickHouse keeps running
 * a query whose client has gone unless the request is read-only *and*
 * `cancel_http_readonly_queries_on_client_close` is set; queries are POSTs,
 * which ClickHouse does not treat as read-only by default. Measured against
 * ClickHouse 26.6: with both settings an aborted query leaves
 * `system.processes` within 250ms; with either alone it is still running 3s
 * later.
 *
 * `readonly: 2` rather than 1 because 1 also forbids the per-query limit
 * settings. It is a second guarantee as well: a connection the app holds cannot
 * write or change schema even if something upstream went wrong.
 */
export const READONLY_QUERY_SETTINGS = Object.freeze({
  readonly: "2",
  cancel_http_readonly_queries_on_client_close: 1,
} as const);

/**
 * Every setting the app sends to a user at this `readonly` level: the read-only
 * guard plus the query limits, or nothing for a `readonly = 1` user.
 */
export function clickHouseSettingsForReadonlyLevel(level: ReadonlyLevel, limits: QueryLimits) {
  if (level === 1) return undefined;
  return Object.freeze({ ...READONLY_QUERY_SETTINGS, ...queryLimitSettings(limits) });
}

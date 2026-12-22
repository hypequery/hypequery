/**
 * Per-query ClickHouse resource limits, as the app's executor applies them.
 *
 * A copy of `packages/execution-contract/src/query-limits.ts`, which is private
 * to the app: the engine judges a `readonly = 1` profile against the executor's
 * defaults and caps its own checks with the same settings. The app's
 * `onboard-engine-query-limits.test.ts` fails if the two drift.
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

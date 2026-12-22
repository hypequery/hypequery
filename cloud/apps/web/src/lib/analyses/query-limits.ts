import { DEFAULT_QUERY_LIMITS } from "@hypequery-app/execution-contract";

/**
 * Why a query went over a limit, in words a person can act on.
 *
 * Core reports every `budget-exceeded` failure with one fixed line ("The
 * invocation budget was exceeded."), whether the query ran too long, ran out
 * of memory or returned too much. The gateway's `code` says which; this turns
 * it into a message with what to change. Time and memory depend on how busy
 * the customer's ClickHouse is, so the same query can pass on a second try:
 * those are `retryable`.
 */
export type QueryLimitFailure = {
  readonly message: string;
  readonly retryable: boolean;
};

const seconds = DEFAULT_QUERY_LIMITS.maxExecutionSeconds;
const rows = DEFAULT_QUERY_LIMITS.maxResultRows.toLocaleString("en");
const megabytes = Math.round(DEFAULT_QUERY_LIMITS.maxResultBytes / 1024 ** 2);

const TIME: QueryLimitFailure = {
  message: `The query took longer than the ${seconds}-second limit. Narrow the date range, use a coarser time grain, or group by fewer fields.`,
  retryable: true,
};
const MEMORY: QueryLimitFailure = {
  message:
    "The query needed more memory than one query is allowed. Group by fewer or coarser fields, or narrow the date range.",
  retryable: true,
};
const RESULT: QueryLimitFailure = {
  message: `The result is too large: over ${rows} rows or ${megabytes} MB, counting the steps inside the query. Add a filter, use a coarser time grain, or lower the limit.`,
  retryable: false,
};
const BODY: QueryLimitFailure = {
  message: "The query is too large to send. Use fewer filter values.",
  retryable: false,
};
const OTHER: QueryLimitFailure = {
  message:
    "The query went over a resource limit. Narrow the date range or use a coarser time grain, then try again.",
  retryable: false,
};

const BY_CODE: Readonly<Record<string, QueryLimitFailure>> = {
  HQ_EXEC_QUERY_TIME_LIMIT: TIME,
  HQ_EXEC_QUERY_MEMORY_LIMIT: MEMORY,
  HQ_EXEC_QUERY_RESULT_LIMIT: RESULT,
  HQ_SEMANTIC_BUDGET_EXCEEDED: RESULT,
  HQ_EXEC_BODY_TOO_LARGE: BODY,
  HQ_CLOUD_SEMANTIC_BODY_TOO_LARGE: BODY,
};

/** The message for a `budget-exceeded` failure with this gateway code. */
export function queryLimitFailure(code: string | undefined): QueryLimitFailure {
  return (code !== undefined && Object.hasOwn(BY_CODE, code) ? BY_CODE[code] : undefined) ?? OTHER;
}

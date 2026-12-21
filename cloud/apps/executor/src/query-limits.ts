import {
  DEFAULT_QUERY_LIMITS,
  queryLimitSettings,
  type QueryLimits,
} from "@hypequery-app/execution-contract";

// Defined in the contract so the app's connection test, schema discovery and measure
// probes use the same numbers and settings.
export { DEFAULT_QUERY_LIMITS, queryLimitSettings, type QueryLimits };

/**
 * ClickHouse error codes for a limit above being hit. Measured against
 * ClickHouse 26.6: time 159, memory 241, result rows or bytes 396.
 */
const LIMIT_CODES: Readonly<Record<string, string>> = Object.freeze({
  "159": "HQ_EXEC_QUERY_TIME_LIMIT",
  "160": "HQ_EXEC_QUERY_TIME_LIMIT",
  "241": "HQ_EXEC_QUERY_MEMORY_LIMIT",
  "158": "HQ_EXEC_QUERY_RESULT_LIMIT",
  "307": "HQ_EXEC_QUERY_RESULT_LIMIT",
  "396": "HQ_EXEC_QUERY_RESULT_LIMIT",
});

/** How deep to look through `cause` for the ClickHouse error. */
const MAX_CAUSE_DEPTH = 5;

/**
 * The closed failure for a query stopped by one of these limits, or undefined.
 *
 * The data plane forwards a failure only when it carries the
 * `hypequerySemanticFailure` marker, and otherwise reports a generic
 * `executor-failed`. Claiming `budget-exceeded` here tells the caller the query
 * was too expensive, which they can fix, without ClickHouse's own message (which
 * names settings, sizes, and sometimes the query) ever leaving the executor.
 */
export function queryLimitFailure(error: unknown) {
  let current: unknown = error;
  for (let depth = 0; depth < MAX_CAUSE_DEPTH && current; depth++) {
    const code = (current as { code?: unknown }).code;
    const mapped = code === undefined ? undefined : LIMIT_CODES[String(code)];
    if (mapped) {
      return Object.assign(new Error("The query exceeded a resource limit."), {
        hypequerySemanticFailure: true as const,
        category: "budget-exceeded" as const,
        code: mapped,
        retryable: false,
        relist: false,
      });
    }
    current = (current as { cause?: unknown }).cause;
  }
  return undefined;
}

/**
 * ClickHouse errors a dataset's definition causes, by error code:
 * the data model no longer matches the database, so the query fails the
 * same way every time until someone changes one or the other. Each gets a
 * stable code and a fixed sentence saying what to check; ClickHouse's own
 * message (which names columns, tables and SQL) still never leaves the
 * executor (decision 0003).
 */
const DEFINITION_FAILURES: Readonly<Record<string, { code: string; message: string }>> =
  Object.freeze({
    "16": {
      code: "HQ_EXEC_UNKNOWN_COLUMN",
      message:
        "A column this dataset reads doesn't exist in ClickHouse: it may have been renamed or dropped. Check the dataset's fields against the table.",
    },
    "47": {
      code: "HQ_EXEC_UNKNOWN_COLUMN",
      message:
        "A column this dataset reads doesn't exist in ClickHouse: it may have been renamed or dropped. Check the dataset's fields against the table.",
    },
    "60": {
      code: "HQ_EXEC_UNKNOWN_TABLE",
      message:
        "The table this dataset reads doesn't exist in ClickHouse, or the connection's user can't see it.",
    },
    "81": {
      code: "HQ_EXEC_UNKNOWN_DATABASE",
      message: "The database this dataset reads doesn't exist in ClickHouse.",
    },
    "43": {
      code: "HQ_EXEC_TYPE_MISMATCH",
      message:
        "A field's ClickHouse type doesn't fit how the dataset uses it, e.g. a sum over a text column. Check the measure's column type.",
    },
    "53": {
      code: "HQ_EXEC_TYPE_MISMATCH",
      message:
        "A field's ClickHouse type doesn't fit how the dataset uses it, e.g. a sum over a text column. Check the measure's column type.",
    },
    "386": {
      code: "HQ_EXEC_TYPE_MISMATCH",
      message:
        "A field's ClickHouse type doesn't fit how the dataset uses it, e.g. a sum over a text column. Check the measure's column type.",
    },
    "46": {
      code: "HQ_EXEC_UNKNOWN_FUNCTION",
      message: "A SQL expression in this dataset calls a function ClickHouse doesn't have.",
    },
    "62": {
      code: "HQ_EXEC_SQL_SYNTAX",
      message: "A SQL expression in this dataset isn't valid ClickHouse SQL.",
    },
    "497": {
      code: "HQ_EXEC_CLICKHOUSE_ACCESS_DENIED",
      message: "The connection's ClickHouse user isn't allowed to read what this dataset reads.",
    },
  });

/** The closed failure for a ClickHouse error the dataset's definition causes, or undefined. */
export function definitionFailure(error: unknown) {
  let current: unknown = error;
  for (let depth = 0; depth < MAX_CAUSE_DEPTH && current; depth++) {
    const code = (current as { code?: unknown }).code;
    const mapped = code === undefined ? undefined : DEFINITION_FAILURES[String(code)];
    if (mapped) {
      return Object.assign(new Error(mapped.message), {
        hypequerySemanticFailure: true as const,
        category: "configuration-invalid" as const,
        code: mapped.code,
        retryable: false,
        relist: false,
      });
    }
    current = (current as { cause?: unknown }).cause;
  }
  return undefined;
}

/**
 * ClickHouse errors from a value it couldn't read as its column's type, by
 * code: a date or timestamp that isn't one, or an ID that isn't a UUID.
 * Filter values reach ClickHouse as literals compared with typed columns, so
 * this is almost always the caller's value (2026-12-03: `gte "not-a-date"`,
 * `eq ""` on a UUID), which they can fix; it used to be `executor-failed`,
 * which says to retry. Measured against ClickHouse 26.6. `TYPE_MISMATCH` (53),
 * which a value can also cause, stays a definition failure: it is as often
 * the dataset's.
 */
const VALUE_CODES: ReadonlySet<string> = new Set([
  "38", // CANNOT_PARSE_DATE
  "41", // CANNOT_PARSE_DATETIME
  "376", // CANNOT_PARSE_UUID
]);

/** The closed failure for a value ClickHouse couldn't parse as its field's type, or undefined. */
export function valueFailure(error: unknown) {
  let current: unknown = error;
  for (let depth = 0; depth < MAX_CAUSE_DEPTH && current; depth++) {
    const code = (current as { code?: unknown }).code;
    if (code !== undefined && VALUE_CODES.has(String(code))) {
      return Object.assign(
        new Error(
          "A value in the query isn't valid for its field's type: dates and timestamps as ISO 8601 (2026-06-01 or 2026-06-01T12:00:00Z), IDs in full. Check each filter's value against the field's type and query again.",
        ),
        {
          hypequerySemanticFailure: true as const,
          category: "input-invalid" as const,
          code: "HQ_EXEC_VALUE_INVALID",
          retryable: false,
          relist: false,
        },
      );
    }
    current = (current as { cause?: unknown }).cause;
  }
  return undefined;
}

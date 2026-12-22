import type { RequestLogOutcomeCategory } from "./outcome";

/**
 * What a failed request means, in plain words, for the Logs page.
 * Access and limit refusals have their own copy (`access-refusals.ts`); this
 * covers everything else: the query, the data model and the database. Keyed
 * by the stable failure code first, then by outcome category, so every
 * failure says something better than its slug. Copy lives here, not in the
 * stored row, so it can improve without rewriting history.
 */
export type FailureExplanation = {
  /** A short label, e.g. for the list row. */
  readonly title: string;
  readonly explanation: string;
  readonly fix: string;
};

const DATA_MODEL_FIX =
  "Open the dataset in the Data Model, check its fields against the ClickHouse table, then publish again.";

const BY_CODE: Readonly<Record<string, FailureExplanation>> = {
  HQ_EXEC_UNKNOWN_COLUMN: {
    title: "Column missing in ClickHouse",
    explanation:
      "The dataset reads a column ClickHouse doesn't have. It was probably renamed or dropped after the dataset was published.",
    fix: DATA_MODEL_FIX,
  },
  HQ_EXEC_UNKNOWN_TABLE: {
    title: "Table missing in ClickHouse",
    explanation:
      "The table this dataset reads doesn't exist, or the connection's ClickHouse user can't see it.",
    fix: "Check the table still exists and the connection's user can read it, or point the dataset at the new table.",
  },
  HQ_EXEC_UNKNOWN_DATABASE: {
    title: "Database missing in ClickHouse",
    explanation: "The database this dataset reads doesn't exist on the connection.",
    fix: "Check the connection's database in Settings › Connection.",
  },
  HQ_EXEC_TYPE_MISMATCH: {
    title: "Column type doesn't fit",
    explanation:
      "A field's ClickHouse type doesn't fit how the dataset uses it, for example a sum over a text column, or a filter value of the wrong type.",
    fix: "Check the measure's or dimension's column type in the Data Model, or the filter value sent.",
  },
  HQ_EXEC_UNKNOWN_FUNCTION: {
    title: "Unknown ClickHouse function",
    explanation: "A SQL expression in the dataset calls a function this ClickHouse doesn't have.",
    fix: "Change the expression in the Data Model to a function your ClickHouse version supports.",
  },
  HQ_EXEC_SQL_SYNTAX: {
    title: "Invalid SQL in the dataset",
    explanation: "A SQL expression in the dataset isn't valid ClickHouse SQL.",
    fix: "Fix the expression in the Data Model, then publish again.",
  },
  HQ_EXEC_CLICKHOUSE_ACCESS_DENIED: {
    title: "ClickHouse refused access",
    explanation: "The connection's ClickHouse user isn't allowed to read what this dataset reads.",
    fix: "Grant the connection's user SELECT on the table, or use a user that has it.",
  },
  HQ_EXEC_QUERY_TIME_LIMIT: {
    title: "The query timed out",
    explanation: "ClickHouse stopped the query at its time limit.",
    fix: "Narrow the date range or filters, group by fewer fields, or use a coarser time grain.",
  },
  HQ_EXEC_QUERY_MEMORY_LIMIT: {
    title: "Query used too much memory",
    explanation: "ClickHouse stopped the query at its memory limit.",
    fix: "Group by fewer or lower-cardinality fields, or narrow the date range.",
  },
  HQ_EXEC_QUERY_RESULT_LIMIT: {
    title: "Result too large",
    explanation: "The query returned more rows or bytes than a query may.",
    fix: "Add a limit, group by fewer fields, or filter it down.",
  },
  // The invocation's own budget: its deadline (Maximum query time, Settings › Connection) or
  // the rows a query may return. The first query after a database wakes is often the one.
  HQ_SEMANTIC_BUDGET_EXCEEDED: {
    title: "The query timed out",
    explanation:
      "The query ran past its time limit (Maximum query time in Settings › Connection, 30 seconds unless changed).",
    fix: "Try again; a database waking from idle is slow at first. Otherwise narrow the query or raise the limit.",
  },
  HQ_EXEC_CONNECTION_UNAVAILABLE: {
    title: "Couldn't reach ClickHouse",
    explanation: "hypequery couldn't connect to the database, or couldn't read its credentials.",
    fix: "Check the ClickHouse host is up and reachable, and test the connection in Settings › Connection.",
  },
  HQ_EXEC_CLICKHOUSE_NOT_CONFIGURED: {
    title: "No ClickHouse connection",
    explanation: "The project has no ClickHouse connection to run the query on.",
    fix: "Add a connection in Settings › Connection.",
  },
  HQ_EXEC_CLICKHOUSE_ADDRESS_BLOCKED: {
    title: "ClickHouse host not allowed",
    explanation: "The connection's host resolves to an address hypequery won't connect to.",
    fix: "Use a public ClickHouse host, not a private or local address.",
  },
  HQ_EXEC_SATURATED: {
    title: "Executor busy",
    explanation: "Too many queries were running at once, so this one was turned away.",
    fix: "Try again shortly; it usually clears within seconds.",
  },
  HQ_EXEC_UNKNOWN_FIELD: {
    title: "Unknown field",
    explanation: "The query named a field the published dataset doesn't have.",
    fix: "Check the field names against the dataset; a recent publish may have renamed or removed one.",
  },
  HQ_CLOUD_SEMANTIC_FIELD_UNSUPPORTED: {
    title: "Unsupported query field",
    explanation: "The query used a field dataset queries don't support yet.",
    fix: "Remove the fields listed below from the query.",
  },
  HQ_CLOUD_SEMANTIC_QUERY_INVALID: {
    title: "Invalid query",
    explanation: "The query doesn't fit the dataset: a field, filter or operator it doesn't offer.",
    fix: "Check the query against the dataset's schema; the path below points at the part refused.",
  },
  HQ_CLOUD_SEMANTIC_BODY_INVALID: {
    title: "Request body not JSON",
    explanation: "The request body wasn't a JSON object.",
    fix: "Send the query as a JSON object.",
  },
  CLIENT_SCHEMA_CHANGED: {
    title: "Client built for an older schema",
    explanation: "The caller's generated client was built before this dataset's last publish.",
    fix: "Regenerate the client from the current release.",
  },
  HQ_SEMANTIC_CANCELLED: {
    title: "Cancelled",
    explanation: "The query ran past the execution deadline, or the caller went away.",
    fix: "Narrow the query, or try again.",
  },
};

const BY_CATEGORY: Partial<Record<RequestLogOutcomeCategory, FailureExplanation>> = {
  "input-invalid": BY_CODE.HQ_CLOUD_SEMANTIC_QUERY_INVALID!,
  "configuration-invalid": {
    title: "Data model doesn't match ClickHouse",
    explanation:
      "The published dataset and the database disagree, or the connection is misconfigured.",
    fix: DATA_MODEL_FIX,
  },
  "not-found": {
    title: "Dataset not found",
    explanation: "No published dataset matches this request.",
    fix: "Check the dataset's name, and that it is published.",
  },
  "budget-exceeded": BY_CODE.HQ_SEMANTIC_BUDGET_EXCEEDED!,
  cancelled: BY_CODE.HQ_SEMANTIC_CANCELLED!,
  "stale-activation": {
    title: "Release changed mid-request",
    explanation: "A new release was published while this request was running.",
    fix: "Try again; it runs on the new release.",
  },
  "unsupported-capability": {
    title: "Not supported",
    explanation: "The query asked for something this dataset or release can't do.",
    fix: "Change the query, or the dataset, to something it supports.",
  },
  // Without a ClickHouse code it's hypequery's own query service, not the database.
  "executor-unavailable": {
    title: "The query service is unavailable",
    explanation: "hypequery's query service didn't answer.",
    fix: "Try again in a moment, and quote the request ID to support if it keeps happening.",
  },
  "executor-failed": {
    title: "ClickHouse couldn't run the query",
    explanation:
      "The query reached ClickHouse and failed there, for a reason hypequery doesn't recognise yet.",
    fix: "Try the dataset's measures one at a time in the Data Model to find which one fails, and quote the request ID to support.",
  },
  "output-invalid": {
    title: "Unexpected result",
    explanation: "ClickHouse answered, but not in the shape the dataset says.",
    fix: "Check the dataset's column types against the table, then quote the request ID to support.",
  },
  "gateway-capacity": BY_CODE.HQ_EXEC_SATURATED!,
  "unexpected-internal-failure": {
    title: "Internal error",
    explanation: "Something failed on hypequery's side.",
    fix: "Try again, and quote the request ID to support if it keeps happening.",
  },
};

/**
 * A failure in a few words for a tile or chat step ("The query timed out"),
 * in place of Core's own sentence. The full explanation stays in Logs.
 * Falls back to `message` for a failure with no explanation.
 */
export function shortFailureMessage(
  code: string | null | undefined,
  category: RequestLogOutcomeCategory | null | undefined,
  message: string,
): string {
  return failureExplanation(code, category)?.title ?? message;
}

/** The explanation for a failed request, or null for a success or an unknown outcome. */
export function failureExplanation(
  code: string | null | undefined,
  category: RequestLogOutcomeCategory | null | undefined,
): FailureExplanation | null {
  if (category === "success") return null;
  return (
    (code ? BY_CODE[code] : undefined) ?? (category ? BY_CATEGORY[category] : undefined) ?? null
  );
}

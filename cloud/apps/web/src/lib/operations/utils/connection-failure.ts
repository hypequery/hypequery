import type { ClickHouseConnectionError } from "@/lib/clickhouse/test-connection";
import { OperationError, type OperationErrorCode } from "../errors";

/** What an operation that reaches the project's ClickHouse can answer when it can't. */
export const CONNECTION_FAILURES = [
  "CONNECTION_AUTH_FAILED",
  "CONNECTION_UNREACHABLE",
  "CONNECTION_QUERY_FAILED",
] as const satisfies readonly OperationErrorCode[];

/** A ClickHouse refusal as the code that says what to do next. */
export function connectionFailure(
  kind: ClickHouseConnectionError["kind"],
  message: string,
): OperationError {
  const code =
    kind === "access"
      ? "CONNECTION_AUTH_FAILED"
      : kind === "query"
        ? "CONNECTION_QUERY_FAILED"
        : "CONNECTION_UNREACHABLE";
  return new OperationError(code, message);
}

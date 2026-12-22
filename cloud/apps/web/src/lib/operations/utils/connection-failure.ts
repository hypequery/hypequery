import type { ClickHouseConnectionError } from "@/lib/clickhouse/test-connection";
import type { GateResult } from "@/lib/semantic-draft/checks/gate-types";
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

/**
 * The gates catch ClickHouse's errors and flag them, so a refused login or an
 * unreachable host arrives as a failed gate. Null when the model itself needs a
 * fix, including when it needs one as well.
 */
export function gateConnectionFailure(
  gates: readonly GateResult[],
  message: string,
): OperationError | null {
  const failing = gates.filter((gate) => !gate.ok);
  if (failing.length === 0) return null;
  if (!failing.every((gate) => gate.accessDenied || gate.unreachable)) return null;
  return connectionFailure(
    failing.some((gate) => gate.accessDenied) ? "access" : "connection",
    message,
  );
}

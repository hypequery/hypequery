import {
  isProtocolEventOperationKind,
  validateProtocolEventOperation,
  type ProtocolDatasetQuery,
  type ProtocolEventOperation,
} from "@hypequery/protocol";
import { contractError } from "./errors.js";

/**
 * RFC 0027 funnel and retention operations in the app execution envelope
 * (AN-V3).
 *
 * They travel beside dataset queries as the envelope's `operation`, and only
 * ever in semantic invocation version 1: RFC 0027 uses no extension 2 feature,
 * so the executor's `invocationVersionFor` always sends them at version 1. The
 * protocol validator checks syntax, closed records and Core's structural
 * ceilings (2–10 steps, a window of at most 365 days, 1–52 periods, at most 3
 * breakdown dimensions). Whether the dataset declares events, whether each
 * field exists and may be used, the bounded time range (at most 731 days) and
 * the row budget depend on the contract and the caller, so the deployment data
 * plane checks those on the worker.
 */

/** What the envelope's `operation` may carry: a dataset query, or a funnel or retention. */
export type CloudExecutionOperation = ProtocolDatasetQuery | ProtocolEventOperation;

/** True when an operation is a funnel or retention rather than a dataset query. */
export function isCloudEventOperation(
  operation: CloudExecutionOperation,
): operation is ProtocolEventOperation {
  return isProtocolEventOperationKind(operation.kind);
}

/** True when an untrusted operation's `kind` names a funnel or retention. */
export function looksLikeEventOperation(value: unknown): boolean {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    isProtocolEventOperationKind((value as { kind?: unknown }).kind)
  );
}

/**
 * Validates an untrusted funnel or retention operation.
 *
 * Like the dataset query path, the protocol's precise error is not chained or
 * quoted: it can echo a step condition's literal, which must not reach a log
 * on this path. Its path (`$.steps[1].where[0]`) names only our own schema, so
 * it is kept, prefixed with the envelope's `operation`.
 */
export function validateCloudEventOperation(value: unknown): ProtocolEventOperation {
  try {
    return validateProtocolEventOperation(value);
  } catch (error) {
    const path = (error as { path?: unknown } | null)?.path;
    contractError(
      "HQ_EXEC_OPERATION_INVALID",
      typeof path === "string" && path.startsWith("$") ? `operation${path.slice(1)}` : "operation",
      "is not a valid funnel or retention operation",
    );
  }
}

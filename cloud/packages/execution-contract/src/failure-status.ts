import type {
  ProtocolSemanticInvocationFailure,
  ProtocolSemanticInvocationFailureCategory,
} from "@hypequery/protocol";

/**
 * The HTTP status each failure category is answered with, by the executor and
 * by the gateway alike: one table, so the two hops cannot disagree about what
 * a refusal looks like. Exhaustive by type, so adding a protocol category
 * fails the build here instead of silently becoming a 500.
 */
export const SEMANTIC_FAILURE_HTTP_STATUS: Readonly<
  Record<ProtocolSemanticInvocationFailureCategory, number>
> = Object.freeze({
  "configuration-invalid": 500,
  "not-found": 404,
  unauthenticated: 401,
  forbidden: 403,
  "tenant-required": 400,
  "input-invalid": 400,
  "budget-exceeded": 413,
  cancelled: 499,
  "stale-activation": 409,
  "unsupported-capability": 501,
  "executor-unavailable": 503,
  "executor-failed": 502,
  "output-invalid": 502,
});

/**
 * Failure codes answered with a status other than their category's. A query
 * the data plane stopped at the execution deadline is `cancelled` like a
 * caller who went away, but it is the server's timeout, not the client's
 * disconnect (499), so it is a 504.
 */
export const SEMANTIC_FAILURE_CODE_HTTP_STATUS: Readonly<Record<string, number>> = Object.freeze({
  HQ_SEMANTIC_CANCELLED: 504,
});

/** The status one failure is answered with. */
export function semanticFailureHttpStatus(
  failure: Pick<ProtocolSemanticInvocationFailure, "category" | "code">,
): number {
  return Object.hasOwn(SEMANTIC_FAILURE_CODE_HTTP_STATUS, failure.code)
    ? SEMANTIC_FAILURE_CODE_HTTP_STATUS[failure.code]!
    : SEMANTIC_FAILURE_HTTP_STATUS[failure.category];
}

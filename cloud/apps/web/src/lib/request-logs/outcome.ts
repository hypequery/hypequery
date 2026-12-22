import type { ProtocolSemanticInvocationFailureCategory } from "@hypequery/protocol";
import { SEMANTIC_FAILURE_HTTP_STATUS } from "@hypequery-app/execution-contract";

export type RequestLogOutcomeCategory =
  | "success"
  | ProtocolSemanticInvocationFailureCategory
  | "gateway-capacity"
  | "unexpected-internal-failure";

export const REQUEST_LOG_OUTCOME_CATEGORIES = [
  "success",
  "configuration-invalid",
  "not-found",
  "unauthenticated",
  "forbidden",
  "tenant-required",
  "input-invalid",
  "budget-exceeded",
  "cancelled",
  "stale-activation",
  "unsupported-capability",
  "executor-unavailable",
  "executor-failed",
  "output-invalid",
  "gateway-capacity",
  "unexpected-internal-failure",
] as const satisfies readonly RequestLogOutcomeCategory[];

/**
 * Every outcome category and the HTTP status its caller receives: the one
 * table both directions are read from. The protocol's categories come from
 * the executor's own table, so a status means the same thing on both hops.
 */
const OUTCOME_HTTP_STATUS: Readonly<Record<RequestLogOutcomeCategory, number>> = {
  success: 200,
  ...SEMANTIC_FAILURE_HTTP_STATUS,
  "gateway-capacity": 429,
  "unexpected-internal-failure": 500,
};

/** The status an outcome is answered with. */
export function httpStatusForOutcome(category: RequestLogOutcomeCategory): number {
  return OUTCOME_HTTP_STATUS[category];
}

/**
 * Statuses exactly one category is answered with. 400 (`input-invalid` or
 * `tenant-required`), 500 (`configuration-invalid` or an unexpected failure),
 * 502 (`executor-failed` or `output-invalid`) and 504 (a deadline
 * cancellation) can't be read back, so are absent.
 */
const UNAMBIGUOUS_STATUS = (() => {
  const byStatus = new Map<number, RequestLogOutcomeCategory[]>();
  for (const category of REQUEST_LOG_OUTCOME_CATEGORIES) {
    const status = OUTCOME_HTTP_STATUS[category];
    byStatus.set(status, [...(byStatus.get(status) ?? []), category]);
  }
  return new Map(
    [...byStatus].flatMap(([status, categories]) =>
      categories.length === 1 ? [[status, categories[0]!] as const] : [],
    ),
  );
})();

/**
 * The category a status can only mean, or undefined where several share it
 * (or none does). Never a guess: a caller answering with an ambiguous status
 * names its outcome explicitly, and the request log records an unattributed
 * one as `unexpected-internal-failure` rather than inventing a cause.
 */
export function outcomeCategoryForStatus(status: number): RequestLogOutcomeCategory | undefined {
  if (status >= 200 && status < 400) return "success";
  return UNAMBIGUOUS_STATUS.get(status);
}

/** What `finish` logs when the caller named no outcome. */
export function fallbackOutcomeCategory(status: number): RequestLogOutcomeCategory {
  return outcomeCategoryForStatus(status) ?? "unexpected-internal-failure";
}

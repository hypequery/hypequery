import type { InvocationOutcome } from "@/lib/request-logs/recorder";
import {
  fallbackOutcomeCategory,
  type RequestLogOutcomeCategory,
} from "@/lib/request-logs/outcome";

/** How a request ended, as its caller received it and its request log records it. */
export interface FinalOutcome {
  readonly outcomeCategory: RequestLogOutcomeCategory;
  readonly failureCode: string | null;
}

/** A request that ended without reaching a response: the app's own failure. */
export const UNSETTLED_OUTCOME: FinalOutcome = Object.freeze({
  outcomeCategory: "unexpected-internal-failure",
  failureCode: null,
});

/** The outcome a response and its explicit outcome (if any) are logged with. */
export function finalOutcome(status: number, outcome?: InvocationOutcome): FinalOutcome {
  return {
    outcomeCategory: outcome?.outcomeCategory ?? fallbackOutcomeCategory(status),
    failureCode: outcome?.failureCode ?? null,
  };
}

/** Categories that are always the app's side of the request. */
const CLOUD_SIDE_CATEGORIES: ReadonlySet<RequestLogOutcomeCategory> = new Set([
  "executor-unavailable",
  "unexpected-internal-failure",
]);

/**
 * The app's own failures under a category that is otherwise the customer's,
 * or answered with a status a customer's failure shares.
 */
const CLOUD_SIDE_FAILURE_CODES: ReadonlySet<string> = new Set([
  // `configuration-invalid`: the app has no execution service configured.
  "HQ_CLOUD_EXECUTOR_NOT_CONFIGURED",
  // `executor-failed`: the executor client threw, or the executor crashed.
  "HQ_CLOUD_EXECUTOR_FAILED",
  "HQ_EXEC_INVOCATION_FAILED",
  // `output-invalid`: the executor's envelope didn't parse.
  "HQ_CLOUD_EXECUTOR_RESPONSE_INVALID",
  // The gateway couldn't read the target's active release, or had none.
  "HQ_CLOUD_GATEWAY_NO_ACTIVE_RELEASE",
  "HQ_CLOUD_RUNTIME_UNAVAILABLE",
  // The query ran but its billing record couldn't be confirmed.
  "HQ_CLOUD_METERING_UNAVAILABLE",
]);

/**
 * What a finished request does with the daily quotas it spent:
 * the one rule REST and MCP both settle by, decided from the outcome the
 * caller finally received (after a metering failure has replaced it).
 *
 * Outages on the app's side give the quota back, so a caller told to retry
 * doesn't spend its allowance on failures it didn't cause: the executor or
 * metering unavailable, no active release, an unexpected internal failure.
 * Everything the caller's own request or configuration caused has still
 * spent it: a refusal, an invalid query, a query stopped at the execution
 * deadline, the customer's ClickHouse misconfigured, or a caller who went away.
 */
export function quotaSettlement(outcome: FinalOutcome): { readonly refundQuota: boolean } {
  return {
    refundQuota:
      CLOUD_SIDE_CATEGORIES.has(outcome.outcomeCategory) ||
      (outcome.failureCode !== null && CLOUD_SIDE_FAILURE_CODES.has(outcome.failureCode)),
  };
}

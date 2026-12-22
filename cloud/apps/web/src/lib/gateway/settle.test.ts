import { describe, expect, it } from "vitest";
import { finalOutcome, quotaSettlement, UNSETTLED_OUTCOME } from "./settle";

describe("quota settlement", () => {
  it.each([
    ["executor-unavailable", "HQ_EXEC_SATURATED"],
    ["executor-unavailable", "HQ_CLOUD_EXECUTOR_UNREACHABLE"],
    ["executor-unavailable", "HQ_CLOUD_METERING_UNAVAILABLE"],
    ["executor-unavailable", "HQ_CLOUD_GATEWAY_NO_ACTIVE_RELEASE"],
    ["unexpected-internal-failure", "HQ_CLOUD_RUNTIME_UNAVAILABLE"],
    ["configuration-invalid", "HQ_CLOUD_EXECUTOR_NOT_CONFIGURED"],
    ["executor-failed", "HQ_CLOUD_EXECUTOR_FAILED"],
    ["executor-failed", "HQ_EXEC_INVOCATION_FAILED"],
    ["output-invalid", "HQ_CLOUD_EXECUTOR_RESPONSE_INVALID"],
  ] as const)("gives the quota back for the app's own failure: %s %s", (category, code) => {
    expect(quotaSettlement({ outcomeCategory: category, failureCode: code })).toEqual({
      refundQuota: true,
    });
  });

  it.each([
    ["success", null],
    ["input-invalid", "HQ_SEMANTIC_INPUT_INVALID"],
    ["forbidden", "HQ_SEMANTIC_FORBIDDEN"],
    ["cancelled", "HQ_SEMANTIC_CANCELLED"],
    ["cancelled", "HQ_CLOUD_EXECUTOR_CANCELLED"],
    ["configuration-invalid", "HQ_EXEC_CLICKHOUSE_NOT_CONFIGURED"],
    ["executor-failed", "HQ_SEMANTIC_EXECUTION_FAILED"],
    ["budget-exceeded", "HQ_SEMANTIC_BUDGET_EXCEEDED"],
  ] as const)("keeps the quota spent when the caller caused it: %s %s", (category, code) => {
    expect(quotaSettlement({ outcomeCategory: category, failureCode: code })).toEqual({
      refundQuota: false,
    });
  });

  it("treats a request that never reached a response as the app's failure", () => {
    expect(quotaSettlement(UNSETTLED_OUTCOME)).toEqual({ refundQuota: true });
  });

  it("prefers the explicit outcome to what the status alone could mean", () => {
    expect(finalOutcome(503, { outcomeCategory: "not-found", failureCode: "X" })).toEqual({
      outcomeCategory: "not-found",
      failureCode: "X",
    });
    expect(finalOutcome(400)).toEqual({
      outcomeCategory: "unexpected-internal-failure",
      failureCode: null,
    });
  });
});

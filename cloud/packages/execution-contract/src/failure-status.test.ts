import { describe, expect, it } from "vitest";
import { semanticFailureHttpStatus } from "./failure-status.js";

describe("semantic failure HTTP status", () => {
  it.each([
    ["input-invalid", "HQ_SEMANTIC_INPUT_INVALID", 400],
    ["configuration-invalid", "HQ_EXEC_CLICKHOUSE_NOT_CONFIGURED", 500],
    ["executor-unavailable", "HQ_EXEC_SATURATED", 503],
    ["executor-failed", "HQ_EXEC_INVOCATION_FAILED", 502],
    ["cancelled", "HQ_EXEC_CLIENT_DISCONNECTED", 499],
    ["unsupported-capability", "HQ_EXEC_OPERATION_NOT_HOSTED", 501],
  ] as const)("answers %s with its category's status", (category, code, status) => {
    expect(semanticFailureHttpStatus({ category, code })).toBe(status);
  });

  it("answers a query stopped at the execution deadline as a server timeout", () => {
    expect(
      semanticFailureHttpStatus({ category: "cancelled", code: "HQ_SEMANTIC_CANCELLED" }),
    ).toBe(504);
  });
});

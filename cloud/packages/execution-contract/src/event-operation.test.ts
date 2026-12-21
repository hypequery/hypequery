import { describe, expect, it } from "vitest";
import { CloudExecutionContractError } from "./errors.js";
import { isCloudEventOperation, validateCloudEventOperation } from "./event-operation.js";
import {
  redactCloudSemanticExecutionRequest,
  validateCloudSemanticExecutionRequest,
} from "./request.js";

const REQUEST_ID = "3f1d9c2e-5b4a-4c8d-9e7f-1a2b3c4d5e6f";
const REVISION = "a".repeat(64);

const ref = (name: string) => ({ kind: "reference", name });
const eq = (name: string, value: string) => ({
  kind: "comparison",
  operator: "eq",
  left: ref(name),
  right: { kind: "literal", value: value },
});
const range = [
  {
    kind: "comparison",
    operator: "gte",
    left: ref("occurredAt"),
    right: { kind: "literal", value: "2026-10-01" },
  },
  {
    kind: "comparison",
    operator: "lt",
    left: ref("occurredAt"),
    right: { kind: "literal", value: "2026-11-01" },
  },
];

const funnel = {
  kind: "funnel",
  dataset: "activity",
  steps: [
    { name: "signed_up", where: [eq("eventName", "signup")] },
    { name: "first_query", where: [eq("eventName", "query_run")] },
  ],
  window: "7 day",
  filters: range,
};

const retention = {
  kind: "retention",
  dataset: "activity",
  start: { where: [eq("eventName", "signup")] },
  return: { where: [eq("eventName", "query_run")] },
  grain: "week",
  periods: 8,
  filters: range,
};

function request(operation: unknown, overrides: Record<string, unknown> = {}) {
  return {
    kind: "hypequery-cloud-semantic-execution",
    version: 2,
    requestId: REQUEST_ID,
    target: { projectId: "project-1" },
    activationRevision: REVISION,
    principal: { subject: "member", roles: [], scopes: [] },
    operation,
    ...overrides,
  };
}

function refusal(run: () => unknown) {
  try {
    run();
  } catch (error) {
    if (error instanceof CloudExecutionContractError)
      return { code: error.code, path: error.path, message: error.message };
    throw error;
  }
  throw new Error("expected a CloudExecutionContractError");
}

describe("funnel and retention in the execution envelope (AN-V3)", () => {
  it("accepts a funnel and a retention operation", () => {
    const one = validateCloudSemanticExecutionRequest(request(funnel));
    const two = validateCloudSemanticExecutionRequest(request(retention));
    expect(one.operation).toMatchObject({ kind: "funnel", window: "7 day" });
    expect(two.operation).toMatchObject({ kind: "retention", grain: "week", periods: 8 });
    expect(isCloudEventOperation(one.operation)).toBe(true);
    expect(isCloudEventOperation(two.operation)).toBe(true);
  });

  it("reads one exactly as the protocol's RFC 0027 validator does", () => {
    const validated = validateCloudSemanticExecutionRequest(request(funnel));
    expect(validated.operation).toEqual(validateCloudEventOperation(funnel));
  });

  it("still reads a dataset query as one", () => {
    const validated = validateCloudSemanticExecutionRequest(
      request({ kind: "dataset", dataset: "orders", measures: ["revenue"] }),
    );
    expect(isCloudEventOperation(validated.operation)).toBe(false);
  });

  it("carries the tenant, visibility and constraints beside it", () => {
    const validated = validateCloudSemanticExecutionRequest(
      request(funnel, {
        tenantId: "acme",
        constraints: [eq("plan", "pro")],
      }),
    );
    expect(validated.tenantId).toBe("acme");
    expect(validated.constraints).toHaveLength(1);
    // Constraints never merge into the caller's filters.
    expect((validated.operation as { readonly filters: readonly unknown[] }).filters).toHaveLength(
      2,
    );
  });

  it.each([
    ["an unknown field", { ...funnel, limit: 10 }, "operation"],
    ["one step", { ...funnel, steps: funnel.steps.slice(0, 1) }, "operation.steps"],
    [
      "eleven steps",
      {
        ...funnel,
        steps: Array.from({ length: 11 }, (_, i) => ({
          name: `s${i}`,
          where: [eq("eventName", "x")],
        })),
      },
      "operation.steps",
    ],
    ["a plural window unit", { ...funnel, window: "7 days" }, "operation.window"],
    ["a window over 365 days", { ...funnel, window: "53 week" }, "operation.window"],
    ["no filters", { ...funnel, filters: [] }, "operation.filters"],
    [
      "a breakdown on a reserved name",
      { ...funnel, breakdown: ["step"] },
      "operation.breakdown[0]",
    ],
    [
      "four breakdown dimensions",
      { ...funnel, breakdown: ["a", "b", "c", "d"] },
      "operation.breakdown",
    ],
    [
      "a breakdownLimit without a breakdown",
      { ...funnel, breakdownLimit: 5 },
      "operation.breakdownLimit",
    ],
    ["53 retention periods", { ...retention, periods: 53 }, "operation.periods"],
    ["a funnel's window on retention", { ...retention, window: "7 day" }, "operation"],
  ])("refuses %s", (_label, operation, path) => {
    const refused = refusal(() => validateCloudSemanticExecutionRequest(request(operation)));
    expect(refused.code).toBe("HQ_EXEC_OPERATION_INVALID");
    expect(refused.path.startsWith(path)).toBe(true);
  });

  it("never quotes a refused value", () => {
    const secret = "customer-secret-value";
    const refused = refusal(() =>
      validateCloudSemanticExecutionRequest(
        request({
          ...funnel,
          steps: [
            { name: "a", where: [eq("eventName", secret)] },
            { name: "a", where: [eq("eventName", secret)] },
          ],
        }),
      ),
    );
    expect(refused.code).toBe("HQ_EXEC_OPERATION_INVALID");
    expect(refused.message).not.toContain(secret);
  });

  it("redacts it for logs like a dataset query", () => {
    const redacted = redactCloudSemanticExecutionRequest(
      validateCloudSemanticExecutionRequest(request(funnel)),
    );
    expect(redacted).toMatchObject({ operationKind: "funnel", dataset: "activity" });
    expect(JSON.stringify(redacted)).not.toContain("signup");
  });
});

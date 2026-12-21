import { PROTOCOL_SEMANTIC_FAILURE_MESSAGES } from "@hypequery/protocol";
import { describe, expect, it } from "vitest";
import {
  compiledParameter,
  parseCloudSemanticCompileRequestBody,
  validateCloudSemanticCompileResponse,
} from "./compile.js";
import { CloudExecutionContractError } from "./errors.js";

const envelope = (operation: unknown) =>
  JSON.stringify({
    kind: "hypequery-cloud-semantic-execution",
    version: 2,
    requestId: "3f1d9c2e-5b4a-4c8d-9e7f-1a2b3c4d5e6f",
    target: { projectId: "project-1" },
    activationRevision: "a".repeat(64),
    principal: { subject: "user-1", roles: ["owner"], scopes: [] },
    operation,
  });

const eq = (name: string, value: string) => ({
  kind: "comparison",
  operator: "eq",
  left: { kind: "reference", name },
  right: { kind: "literal", value },
});

const compilation = {
  sql: "SELECT count() AS orders FROM shop.orders WHERE status = ?",
  parameters: ["paid"],
  activationRevision: "a".repeat(64),
  preflight: [{ sql: "SELECT 1", parameters: [] }],
};

function codeOf(run: () => unknown): string {
  try {
    run();
  } catch (error) {
    if (error instanceof CloudExecutionContractError) return error.code;
    throw error;
  }
  throw new Error("expected a CloudExecutionContractError");
}

describe("the app's semantic compile route", () => {
  it("takes the execution envelope for a dataset query", () => {
    const request = parseCloudSemanticCompileRequestBody(
      envelope({ kind: "dataset", dataset: "orders", measures: ["orders"] }),
    );
    expect(request.operation.dataset).toBe("orders");
  });

  // Core's runtime has no compile step for RFC 0027 operations.
  it("refuses a funnel as not hosted", () => {
    expect(
      codeOf(() =>
        parseCloudSemanticCompileRequestBody(
          envelope({
            kind: "funnel",
            dataset: "activity",
            steps: [
              { name: "a", where: [eq("eventName", "signup")] },
              { name: "b", where: [eq("eventName", "query_run")] },
            ],
            window: "7 day",
            filters: [
              { ...eq("occurredAt", "2026-10-01"), operator: "gte" },
              { ...eq("occurredAt", "2026-11-01"), operator: "lt" },
            ],
          }),
        ),
      ),
    ).toBe("HQ_EXEC_OPERATION_NOT_HOSTED");
  });

  it("accepts a compilation and a failure, never both", () => {
    expect(validateCloudSemanticCompileResponse({ ok: true, compilation })).toEqual({
      ok: true,
      compilation,
    });
    const failure = {
      kind: "hypequery-semantic-invocation-failure",
      version: 1,
      category: "forbidden",
      code: "HQ_SEMANTIC_FORBIDDEN",
      message: PROTOCOL_SEMANTIC_FAILURE_MESSAGES.forbidden,
      retryable: false,
      relist: false,
    };
    expect(validateCloudSemanticCompileResponse({ ok: false, failure }).ok).toBe(false);
    expect(
      codeOf(() => validateCloudSemanticCompileResponse({ ok: true, compilation, failure })),
    ).toBe("HQ_EXEC_ENVELOPE_INVALID");
  });

  it("refuses malformed statements and unknown fields", () => {
    expect(
      codeOf(() =>
        validateCloudSemanticCompileResponse({
          ok: true,
          compilation: { ...compilation, sql: "" },
        }),
      ),
    ).toBe("HQ_EXEC_ENVELOPE_INVALID");
    expect(
      codeOf(() =>
        validateCloudSemanticCompileResponse({
          ok: true,
          compilation: { ...compilation, preflight: [{ sql: "SELECT 1" }] },
        }),
      ),
    ).toBe("HQ_EXEC_ENVELOPE_INVALID");
    expect(
      codeOf(() => validateCloudSemanticCompileResponse({ ok: true, compilation, rows: [] })),
    ).toBe("HQ_EXEC_UNKNOWN_FIELD");
  });

  it("sends dates and 64-bit integers as JSON", () => {
    expect(
      compiledParameter([new Date("2026-12-01T00:00:00Z"), 9007199254740993n, "x", 1, null]),
    ).toEqual(["2026-12-01T00:00:00.000Z", "9007199254740993", "x", 1, null]);
  });
});

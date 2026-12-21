import { PROTOCOL_SEMANTIC_FAILURE_MESSAGES } from "@hypequery/protocol";
import { describe, expect, it } from "vitest";
import { CloudExecutionContractError } from "./errors.js";
import { validateCloudSemanticExecutionResponse } from "./response.js";

const result = {
  kind: "hypequery-semantic-invocation-result" as const,
  version: 1 as const,
  activationRevision: "a".repeat(64),
  data: [{ status: "paid", revenue: 100 }],
  meta: { rowCount: 1 },
};

// The protocol pins one fixed public message per category so a provider
// exception can never ride out inside it. A failure carrying anything else is
// rejected, which is worth asserting here rather than hand-writing a string.
const failure = {
  kind: "hypequery-semantic-invocation-failure" as const,
  version: 1 as const,
  category: "forbidden" as const,
  code: "HQ_SEMANTIC_FORBIDDEN",
  message: PROTOCOL_SEMANTIC_FAILURE_MESSAGES.forbidden,
  retryable: false,
  relist: false,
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

describe("the app's semantic execution response", () => {
  it("accepts a success and a failure", () => {
    const success = validateCloudSemanticExecutionResponse({ ok: true, result });
    expect(success.ok).toBe(true);

    const refused = validateCloudSemanticExecutionResponse({ ok: false, failure });
    expect(refused.ok).toBe(false);
  });

  // The gateway forwards whichever arm it gets. If both could be present it
  // would have to choose, and the two boundaries would disagree about what
  // happened.
  it("refuses an envelope carrying both arms", () => {
    expect(
      codeOf(() => validateCloudSemanticExecutionResponse({ ok: true, result, failure })),
    ).toBe("HQ_EXEC_ENVELOPE_INVALID");
    expect(
      codeOf(() => validateCloudSemanticExecutionResponse({ ok: false, failure, result })),
    ).toBe("HQ_EXEC_ENVELOPE_INVALID");
  });

  it("refuses a missing discriminant, unknown fields, and malformed arms", () => {
    expect(codeOf(() => validateCloudSemanticExecutionResponse({ result }))).toBe(
      "HQ_EXEC_ENVELOPE_INVALID",
    );
    expect(
      codeOf(() => validateCloudSemanticExecutionResponse({ ok: true, result, rows: [] })),
    ).toBe("HQ_EXEC_UNKNOWN_FIELD");
    expect(
      codeOf(() => validateCloudSemanticExecutionResponse({ ok: true, result: { data: [] } })),
    ).toBe("HQ_EXEC_ENVELOPE_INVALID");
  });

  // A load balancer's HTML error page and a worker's refusal must not be
  // mistaken for one another by the gateway's parser.
  it("refuses a non-object body", () => {
    expect(codeOf(() => validateCloudSemanticExecutionResponse("<html>502</html>"))).toBe(
      "HQ_EXEC_ENVELOPE_INVALID",
    );
    expect(codeOf(() => validateCloudSemanticExecutionResponse(null))).toBe(
      "HQ_EXEC_ENVELOPE_INVALID",
    );
  });
});

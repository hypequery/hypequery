import { describe, expect, it } from "vitest";
import {
  CLOUD_SEMANTIC_EXECUTION_VERSION,
  CloudExecutionContractError,
  parseCloudSemanticExecutionRequestBody,
  redactCloudSemanticExecutionRequest,
  validateCloudSemanticExecutionRequest,
  type CloudSemanticExecutionRequest,
} from "./index.js";

function request(overrides: Record<string, unknown> = {}) {
  return {
    kind: "hypequery-cloud-semantic-execution",
    version: 2,
    requestId: "3f1d9c2e-5b4a-4c8d-9e7f-1a2b3c4d5e6f",
    target: { projectId: "Imported-Project-42" },
    activationRevision: "A".repeat(64),
    principal: { subject: "private-subject", roles: ["Writer", "Analyst"], scopes: [] },
    tenantId: "private-tenant",
    operation: { kind: "dataset", dataset: "orders", measures: ["revenue"] },
    ...overrides,
  };
}

function codeOf(run: () => unknown) {
  try {
    run();
  } catch (error) {
    expect(error).toBeInstanceOf(CloudExecutionContractError);
    return (error as CloudExecutionContractError).code;
  }
  throw new Error("expected refusal");
}

describe("project-only execution request", () => {
  it("preserves opaque project identity while canonicalizing the shared authority and pin", () => {
    const parsed = validateCloudSemanticExecutionRequest(request());
    expect(parsed.target).toEqual({ projectId: "Imported-Project-42" });
    expect(parsed.version).toBe(2);
    expect(parsed.activationRevision).toBe("a".repeat(64));
    expect(parsed.principal?.roles).toEqual(["Analyst", "Writer"]);
    expect(Object.isFrozen(parsed)).toBe(true);
    expect(Object.isFrozen(parsed.target)).toBe(true);
  });

  it("is the only envelope version and refuses the retired environment-target v1", () => {
    expect(CLOUD_SEMANTIC_EXECUTION_VERSION).toBe(2);
    const v1 = request({ version: 1, target: { project: "acme:analytics", environment: "prod" } });
    expect(codeOf(() => validateCloudSemanticExecutionRequest(v1))).toBe(
      "HQ_EXEC_ENVELOPE_INVALID",
    );
    expect(codeOf(() => parseCloudSemanticExecutionRequestBody(JSON.stringify(v1)))).toBe(
      "HQ_EXEC_ENVELOPE_INVALID",
    );
    // A v1 target cannot be smuggled in under the current version either.
    expect(
      codeOf(() =>
        validateCloudSemanticExecutionRequest(
          request({ target: { project: "acme:analytics", environment: "prod" } }),
        ),
      ),
    ).toBe("HQ_EXEC_UNKNOWN_FIELD");
    for (const version of [undefined, 3, "2"]) {
      expect(codeOf(() => validateCloudSemanticExecutionRequest(request({ version })))).toBe(
        "HQ_EXEC_ENVELOPE_INVALID",
      );
    }
  });

  it.each([
    { project: "analytics" },
    { projectId: "one", environment: "prod" },
    { projectId: "one", organizationId: "another" },
    { projectId: "one", slug: "analytics" },
  ])("refuses aliases and ambiguous target selectors: %j", (target) => {
    expect(codeOf(() => validateCloudSemanticExecutionRequest(request({ target })))).toBe(
      "HQ_EXEC_UNKNOWN_FIELD",
    );
  });

  it.each([
    undefined,
    null,
    "",
    " ",
    " leading",
    "trailing ",
    "line\nbreak",
    "\u007f",
    "\u0085",
    "x".repeat(257),
    "é".repeat(129),
    42,
  ])("refuses malformed or oversized project IDs: %j", (projectId) => {
    expect(
      codeOf(() => validateCloudSemanticExecutionRequest(request({ target: { projectId } }))),
    ).toBe("HQ_EXEC_TARGET_INVALID");
  });

  it("requires a pin for live and draft requests and validates draft identity", () => {
    const draftId = "7A1D9C2E-5B4A-4C8D-9E7F-1A2B3C4D5E6F";
    expect(validateCloudSemanticExecutionRequest(request({ draftId })).draftId).toBe(
      draftId.toLowerCase(),
    );
    for (const extra of [{}, { draftId }]) {
      expect(
        codeOf(() =>
          validateCloudSemanticExecutionRequest(
            request({ ...extra, activationRevision: undefined }),
          ),
        ),
      ).toBe("HQ_EXEC_ACTIVATION_INVALID");
    }
    expect(
      codeOf(() => validateCloudSemanticExecutionRequest(request({ draftId: "not-a-draft" }))),
    ).toBe("HQ_EXEC_ENVELOPE_INVALID");
  });

  it("retains explicit anonymous principal and authority guards", () => {
    expect(
      validateCloudSemanticExecutionRequest(request({ principal: null })).principal,
    ).toBeNull();
    for (const principal of [
      undefined,
      { subject: "x", roles: ["a", "a"], scopes: [] },
      { subject: "x", roles: [], scopes: [], admin: true },
    ]) {
      expect(() => validateCloudSemanticExecutionRequest(request({ principal }))).toThrow(
        CloudExecutionContractError,
      );
    }
    expect(
      codeOf(() => validateCloudSemanticExecutionRequest(request({ tenantId: "bad tenant" }))),
    ).toBe("HQ_EXEC_TENANT_INVALID");
  });

  it("shares body and claim limits, including byte-based bounds", () => {
    const body = JSON.stringify(request());
    expect(parseCloudSemanticExecutionRequestBody(new TextEncoder().encode(body)).version).toBe(2);
    expect(
      codeOf(() => parseCloudSemanticExecutionRequestBody(body, { limits: { maxBodyBytes: 1 } })),
    ).toBe("HQ_EXEC_BODY_TOO_LARGE");
    expect(codeOf(() => parseCloudSemanticExecutionRequestBody("{"))).toBe("HQ_EXEC_BODY_INVALID");
    expect(
      codeOf(() => validateCloudSemanticExecutionRequest(request(), { limits: { maxRoles: 1 } })),
    ).toBe("HQ_EXEC_PRINCIPAL_INVALID");
    expect(
      codeOf(() =>
        validateCloudSemanticExecutionRequest(request(), { limits: { maxClaimBytes: 1 } }),
      ),
    ).toBe("HQ_EXEC_PRINCIPAL_INVALID");
  });

  it("refuses metric operations and transport injections", () => {
    expect(
      codeOf(() =>
        validateCloudSemanticExecutionRequest(
          request({ operation: { kind: "metric", dataset: "orders", metric: "revenue" } }),
        ),
      ),
    ).toBe("HQ_EXEC_OPERATION_NOT_HOSTED");
    expect(
      codeOf(() =>
        validateCloudSemanticExecutionRequest(request({ executorUrl: "http://elsewhere" })),
      ),
    ).toBe("HQ_EXEC_UNKNOWN_FIELD");
    const typed = validateCloudSemanticExecutionRequest(request());
    const invalid: CloudSemanticExecutionRequest = {
      ...typed,
      // @ts-expect-error environment selectors are not expressible in v2
      target: { projectId: "one", environment: "prod" },
    };
    expect(invalid.version).toBe(2);
  });

  it("projects only operational identity and omits tenant, subject and query values", () => {
    const redacted = redactCloudSemanticExecutionRequest(
      validateCloudSemanticExecutionRequest(request()),
    );
    expect(redacted).toEqual({
      version: 2,
      requestId: request().requestId,
      projectId: "Imported-Project-42",
      activationRevision: "a".repeat(64),
      operationKind: "dataset",
      dataset: "orders",
      authenticated: true,
      roles: ["Analyst", "Writer"],
      scopes: [],
      tenantPresent: true,
      allCustomers: false,
      fieldVisibilityPresent: false,
      constraintCount: 0,
    });
    expect(JSON.stringify(redacted)).not.toContain("private-");
    expect(redacted).not.toHaveProperty("environment");
    expect(redacted).not.toHaveProperty("operation");
  });
});

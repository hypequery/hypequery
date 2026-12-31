import { describe, expect, it } from "vitest";
import { CloudExecutionContractError } from "./errors.js";
import {
  DEFAULT_CLOUD_SEMANTIC_EXECUTION_LIMITS,
  MAX_PUBLIC_SEMANTIC_BODY_BYTES,
  type CloudSemanticExecutionRequest,
  parseCloudSemanticExecutionRequestBody,
  redactCloudSemanticExecutionRequest,
  validateCloudSemanticExecutionRequest,
} from "./request.js";

const REQUEST_ID = "3f1d9c2e-5b4a-4c8d-9e7f-1a2b3c4d5e6f";
const REVISION = "a".repeat(64);

function request(overrides: Record<string, unknown> = {}) {
  return {
    kind: "hypequery-cloud-semantic-execution",
    version: 2,
    requestId: REQUEST_ID,
    target: { projectId: "project-1" },
    activationRevision: REVISION,
    principal: { subject: "credential-id", roles: ["analyst"], scopes: ["orders:read"] },
    operation: { kind: "dataset", dataset: "orders", measures: ["revenue"] },
    ...overrides,
  };
}

function codeOf(run: () => unknown): string {
  try {
    run();
  } catch (error) {
    if (error instanceof CloudExecutionContractError) return error.code;
    throw error;
  }
  throw new Error("expected a CloudExecutionContractError");
}

describe("the app's semantic execution request", () => {
  it("accepts a well-formed dataset invocation", () => {
    const validated = validateCloudSemanticExecutionRequest(request());

    expect(validated.requestId).toBe(REQUEST_ID);
    expect(validated.target).toEqual({ projectId: "project-1" });
    expect(validated.activationRevision).toBe(REVISION);
    expect(validated.principal?.subject).toBe("credential-id");
    expect(validated.operation.kind).toBe("dataset");
  });

  it("refuses an unknown envelope field rather than ignoring it", () => {
    expect(
      codeOf(() => validateCloudSemanticExecutionRequest(request({ executorUrl: "http://x" }))),
    ).toBe("HQ_EXEC_UNKNOWN_FIELD");
  });

  // The type is the primary guard: a caller cannot build a metric invocation
  // at all. `@ts-expect-error` fails the build if that ever stops being true,
  // which makes this assertion part of `tsc` rather than only of vitest.
  it("does not admit a metric operation in its type", () => {
    const metric = {
      kind: "hypequery-cloud-semantic-execution",
      version: 2,
      requestId: REQUEST_ID,
      target: { projectId: "project-1" },
      activationRevision: REVISION,
      principal: null,
      // @ts-expect-error a standalone metric is not expressible in this envelope
      operation: { kind: "metric", dataset: "orders", metric: "totalRevenue" },
    } satisfies CloudSemanticExecutionRequest;

    expect(metric.operation.kind).toBe("metric");
  });

  // And the runtime check for the other side of the wire, where the worker
  // parses JSON off a socket and no type exists to have prevented it.
  it("refuses a standalone metric operation arriving as untrusted input", () => {
    expect(
      codeOf(() =>
        validateCloudSemanticExecutionRequest(
          request({ operation: { kind: "metric", dataset: "orders", metric: "totalRevenue" } }),
        ),
      ),
    ).toBe("HQ_EXEC_OPERATION_NOT_HOSTED");
  });

  it("requires a pinned activation revision", () => {
    expect(
      codeOf(() =>
        validateCloudSemanticExecutionRequest(request({ activationRevision: undefined })),
      ),
    ).toBe("HQ_EXEC_ACTIVATION_INVALID");
    expect(
      codeOf(() => validateCloudSemanticExecutionRequest(request({ activationRevision: "nope" }))),
    ).toBe("HQ_EXEC_ACTIVATION_INVALID");
  });

  it("accepts an optional UUID draftId and refuses a malformed one", () => {
    const draftId = "7a1d9c2e-5b4a-4c8d-9e7f-1a2b3c4d5e6f";
    expect(validateCloudSemanticExecutionRequest(request({ draftId })).draftId).toBe(draftId);
    expect(validateCloudSemanticExecutionRequest(request()).draftId).toBeUndefined();
    expect(codeOf(() => validateCloudSemanticExecutionRequest(request({ draftId: "nope" })))).toBe(
      "HQ_EXEC_ENVELOPE_INVALID",
    );
  });

  // Dashboard tiles may ask for a longer deadline, bounded at 120 s.
  it("accepts a bounded timeoutMs and refuses anything outside it", () => {
    expect(validateCloudSemanticExecutionRequest(request({ timeoutMs: 120_000 })).timeoutMs).toBe(
      120_000,
    );
    expect(validateCloudSemanticExecutionRequest(request()).timeoutMs).toBeUndefined();
    expect("timeoutMs" in validateCloudSemanticExecutionRequest(request())).toBe(false);
    for (const timeoutMs of [120_001, 999, 0, -1, 1.5, "60000", null]) {
      expect(codeOf(() => validateCloudSemanticExecutionRequest(request({ timeoutMs })))).toBe(
        "HQ_EXEC_ENVELOPE_INVALID",
      );
    }
  });

  // An absent principal is a caller that forgot; null is a caller that means
  // it. Collapsing them would let a bug execute as an anonymous principal.
  it("carries every customer only on a member's request with no tenant (decision 0022)", () => {
    const member = validateCloudSemanticExecutionRequest(
      request({ customers: "all", caller: "member" }),
    );
    expect(member).toMatchObject({ customers: "all", caller: "member" });
    expect(redactCloudSemanticExecutionRequest(member)).toMatchObject({ allCustomers: true });
    const refused = (overrides: Record<string, unknown>) =>
      codeOf(() => validateCloudSemanticExecutionRequest(request(overrides)));
    // No caller, or a customer's caller, can't ask for every customer.
    expect(refused({ customers: "all" })).toBe("HQ_EXEC_CUSTOMERS_INVALID");
    expect(refused({ customers: "all", caller: "credential" })).toBe("HQ_EXEC_CUSTOMERS_INVALID");
    expect(refused({ customers: "all", caller: "end-user" })).toBe("HQ_EXEC_CUSTOMERS_INVALID");
    // Nor alongside the signs of a customer's request.
    for (const sign of [{ tenantId: "customer-42" }, { constraints: [] }])
      expect(refused({ customers: "all", caller: "member", ...sign })).toBe(
        "HQ_EXEC_CUSTOMERS_INVALID",
      );
    // A member's own visibility is the datasets their groups leave open, and may come with it.
    const fieldVisibility = { kind: "hypequery-field-visibility", version: 1, datasets: {} };
    expect(
      validateCloudSemanticExecutionRequest(
        request({ customers: "all", caller: "member", fieldVisibility }),
      ),
    ).toMatchObject({ customers: "all", fieldVisibility });
    expect(refused({ customers: "some", caller: "member" })).toBe("HQ_EXEC_CUSTOMERS_INVALID");
    expect(refused({ caller: "admin" })).toBe("HQ_EXEC_ENVELOPE_INVALID");
    // Requests that don't ask for it are unchanged.
    expect(validateCloudSemanticExecutionRequest(request())).not.toHaveProperty("customers");
  });

  it("separates an absent principal from an explicitly anonymous one", () => {
    expect(
      codeOf(() => validateCloudSemanticExecutionRequest(request({ principal: undefined }))),
    ).toBe("HQ_EXEC_PRINCIPAL_INVALID");
    expect(
      validateCloudSemanticExecutionRequest(request({ principal: null })).principal,
    ).toBeNull();
  });

  it("refuses malformed targets, tenants, request ids, and claims", () => {
    expect(
      codeOf(() => validateCloudSemanticExecutionRequest(request({ target: { projectId: "" } }))),
    ).toBe("HQ_EXEC_TARGET_INVALID");
    expect(
      codeOf(() => validateCloudSemanticExecutionRequest(request({ tenantId: "not a tenant" }))),
    ).toBe("HQ_EXEC_TENANT_INVALID");
    expect(
      codeOf(() => validateCloudSemanticExecutionRequest(request({ requestId: "1234" }))),
    ).toBe("HQ_EXEC_REQUEST_ID_INVALID");
    expect(
      codeOf(() =>
        validateCloudSemanticExecutionRequest(
          request({ principal: { subject: "s", roles: ["analyst", "analyst"], scopes: [] } }),
        ),
      ),
    ).toBe("HQ_EXEC_PRINCIPAL_INVALID");
  });

  // The protocol validates a role or scope as bounded text, so anything it
  // accepts in a deployment contract has to be accepted here. An allowlist of
  // our own would reject at query time what deploy time already allowed.
  it("accepts any claim the deployment contract could legitimately declare", () => {
    const awkward = ["Data Analyst", "finance/ap", "rôle", "scope#1", "orders:read"];
    const validated = validateCloudSemanticExecutionRequest(
      request({ principal: { subject: "user with spaces", roles: awkward, scopes: [] } }),
    );

    expect(validated.principal?.roles).toEqual([...awkward].sort());
    expect(validated.principal?.subject).toBe("user with spaces");
  });

  // The one class that stays refused: these strings reach operational logs.
  it("refuses control characters in a claim", () => {
    for (const bad of ["orders\u0000read", "orders\nread", "orders\u007f", "orders\u009f"]) {
      expect(
        codeOf(() =>
          validateCloudSemanticExecutionRequest(
            request({ principal: { subject: "s", roles: [bad], scopes: [] } }),
          ),
        ),
      ).toBe("HQ_EXEC_PRINCIPAL_INVALID");
    }
  });

  it("refuses a blank claim and one that is only whitespace", () => {
    for (const bad of ["", "   "]) {
      expect(
        codeOf(() =>
          validateCloudSemanticExecutionRequest(
            request({ principal: { subject: "s", roles: [bad], scopes: [] } }),
          ),
        ),
      ).toBe("HQ_EXEC_PRINCIPAL_INVALID");
    }
  });

  // Bytes, not characters, matching the protocol: a multi-byte claim that fits
  // a character budget can still blow a byte budget.
  it("bounds a claim by its UTF-8 byte length", () => {
    const fourByteChars = "\u{1F600}".repeat(20); // 20 chars, 80 bytes
    expect(() =>
      validateCloudSemanticExecutionRequest(
        request({ principal: { subject: "s", roles: [fourByteChars], scopes: [] } }),
        { limits: { maxClaimBytes: 80 } },
      ),
    ).not.toThrow();
    expect(
      codeOf(() =>
        validateCloudSemanticExecutionRequest(
          request({ principal: { subject: "s", roles: [fourByteChars], scopes: [] } }),
          { limits: { maxClaimBytes: 79 } },
        ),
      ),
    ).toBe("HQ_EXEC_PRINCIPAL_INVALID");
  });

  // An unknown field inside the target is our own precise error, not a
  // generic "invalid target".
  it("reports an unknown field inside target as an unknown field", () => {
    expect(
      codeOf(() =>
        validateCloudSemanticExecutionRequest(
          request({ target: { projectId: "project-1", pool: "eu" } }),
        ),
      ),
    ).toBe("HQ_EXEC_UNKNOWN_FIELD");
  });

  it("bounds the number of claims a principal may carry", () => {
    const roles = Array.from({ length: 65 }, (_, index) => `role-${index}`);
    expect(
      codeOf(() =>
        validateCloudSemanticExecutionRequest(
          request({ principal: { subject: "s", roles, scopes: [] } }),
        ),
      ),
    ).toBe("HQ_EXEC_PRINCIPAL_INVALID");
  });

  // Sorted so the same authority serializes identically every time, which is
  // what makes an audit comparison or a cache key mean anything.
  it("normalizes claim order", () => {
    const validated = validateCloudSemanticExecutionRequest(
      request({ principal: { subject: "s", roles: ["writer", "analyst"], scopes: ["b", "a"] } }),
    );

    expect(validated.principal?.roles).toEqual(["analyst", "writer"]);
    expect(validated.principal?.scopes).toEqual(["a", "b"]);
  });
});

describe("the app's semantic execution request body", () => {
  it("refuses an oversized body before parsing it", () => {
    const padding = "x".repeat(DEFAULT_CLOUD_SEMANTIC_EXECUTION_LIMITS.maxBodyBytes);
    const body = JSON.stringify(request({ tenantId: padding }));

    expect(codeOf(() => parseCloudSemanticExecutionRequestBody(body))).toBe(
      "HQ_EXEC_BODY_TOO_LARGE",
    );
  });

  it("accepts a body at the limit and refuses one past it", () => {
    expect(() =>
      parseCloudSemanticExecutionRequestBody(JSON.stringify(request()), {
        limits: { maxBodyBytes: JSON.stringify(request()).length },
      }),
    ).not.toThrow();
    expect(
      codeOf(() =>
        parseCloudSemanticExecutionRequestBody(JSON.stringify(request()), {
          limits: { maxBodyBytes: JSON.stringify(request()).length - 1 },
        }),
      ),
    ).toBe("HQ_EXEC_BODY_TOO_LARGE");
  });

  it("refuses a body that is not JSON", () => {
    expect(codeOf(() => parseCloudSemanticExecutionRequestBody("{"))).toBe("HQ_EXEC_BODY_INVALID");
  });
});

describe("redaction", () => {
  // This boundary refuses customer values, and both sides log the refusal. A
  // message that quoted the value would put it in the log the refusal exists
  // to keep it out of.
  it("never echoes a rejected value in the error message", () => {
    // Each value must actually be rejected for the assertion to mean anything;
    // a well-formed one would pass validation and prove nothing about logging.
    const secrets = [
      { field: "tenantId", value: "tenant super secret" },
      { field: "requestId", value: "request super secret" },
      { field: "activationRevision", value: "activation super secret" },
    ];

    for (const secret of secrets) {
      try {
        validateCloudSemanticExecutionRequest(request({ [secret.field]: secret.value }));
        throw new Error(`expected ${secret.field} to be refused`);
      } catch (error) {
        expect(error).toBeInstanceOf(CloudExecutionContractError);
        expect((error as Error).message).not.toContain(secret.value);
        expect((error as Error).message).toContain(secret.field);
      }
    }
  });

  it("does not echo a rejected principal subject or filter argument", () => {
    const subject = "subject-super-secret";
    try {
      validateCloudSemanticExecutionRequest(
        request({ principal: { subject, roles: "not-an-array", scopes: [] } }),
      );
      throw new Error("expected the principal to be refused");
    } catch (error) {
      expect((error as Error).message).not.toContain(subject);
    }

    const argument = "argument-super-secret";
    try {
      validateCloudSemanticExecutionRequest(
        request({
          operation: {
            kind: "dataset",
            dataset: "orders",
            filters: [{ field: "status", operator: "eq", value: argument }],
            limit: -1,
          },
        }),
      );
      throw new Error("expected the operation to be refused");
    } catch (error) {
      expect((error as Error).message).not.toContain(argument);
    }
  });

  it("keeps correlation and authority in the log projection, and drops identity", () => {
    const projection = redactCloudSemanticExecutionRequest(
      validateCloudSemanticExecutionRequest(request({ tenantId: "customer-42" })),
    );

    expect(projection).toMatchObject({
      version: 2,
      requestId: REQUEST_ID,
      projectId: "project-1",
      activationRevision: REVISION,
      operationKind: "dataset",
      dataset: "orders",
      authenticated: true,
      roles: ["analyst"],
      scopes: ["orders:read"],
      tenantPresent: true,
    });
    const serialized = JSON.stringify(projection);
    expect(serialized).not.toContain("customer-42");
    expect(serialized).not.toContain("credential-id");
  });
});

describe("field visibility and enforced constraints (RFC 0019)", () => {
  const visibility = {
    kind: "hypequery-field-visibility",
    version: 1,
    datasets: { orders: { dimensions: ["region"], measures: "*" } },
  };
  const constraint = {
    kind: "comparison",
    operator: "eq",
    left: { kind: "reference", name: "account" },
    right: { kind: "literal", value: "acct-7" },
  };

  it("carries a valid visibility record and constraints outside the caller's operation", () => {
    const parsed = validateCloudSemanticExecutionRequest(
      request({ fieldVisibility: visibility, constraints: [constraint] }),
    );
    expect(parsed.fieldVisibility).toEqual(visibility);
    expect(parsed.constraints).toHaveLength(1);
    expect(parsed.operation).not.toHaveProperty("filters");
  });

  it("leaves both absent when the gateway sends neither", () => {
    const parsed = validateCloudSemanticExecutionRequest(request());
    expect(parsed).not.toHaveProperty("fieldVisibility");
    expect(parsed).not.toHaveProperty("constraints");
  });

  it("refuses a malformed visibility record without quoting it", () => {
    for (const fieldVisibility of [
      { ...visibility, version: 2 },
      { ...visibility, kind: "other" },
      { ...visibility, datasets: { orders: { dimensions: "everything", measures: [] } } },
      "*",
    ]) {
      expect(
        codeOf(() => validateCloudSemanticExecutionRequest(request({ fieldVisibility }))),
      ).toBe("HQ_EXEC_VISIBILITY_INVALID");
    }
  });

  it("refuses constraints that aren't expressions, or more than the data plane accepts", () => {
    for (const constraints of [
      constraint,
      [{ kind: "comparison", operator: "eq" }],
      Array.from({ length: 33 }, () => constraint),
    ]) {
      expect(codeOf(() => validateCloudSemanticExecutionRequest(request({ constraints })))).toBe(
        "HQ_EXEC_CONSTRAINTS_INVALID",
      );
    }
  });

  it("has room for a full public body plus the largest constraints and a wide visibility record", () => {
    // An embed token's ceiling: 8 constraints of 100 values, 256 characters each.
    const constraints = Array.from({ length: 8 }, (_, i) => ({
      kind: "comparison",
      operator: "in",
      left: { kind: "reference", name: `field_${i}` },
      right: {
        kind: "literal",
        value: {
          $hypequery: {
            type: "array",
            version: 1,
            values: Array.from({ length: 100 }, (_, j) => `${i}-${j}`.padEnd(256, "v")),
          },
        },
      },
    }));
    // A dataset and two join targets of 500 fields each, with long names.
    const fields = Array.from({ length: 500 }, (_, i) => `field_${i}`.padEnd(64, "f"));
    const fieldVisibility = {
      kind: "hypequery-field-visibility",
      version: 1,
      datasets: Object.fromEntries(
        ["orders", "customers", "products"].map((name) => [
          name,
          { dimensions: fields, measures: fields },
        ]),
      ),
    };
    const body = JSON.stringify(request({ constraints, fieldVisibility }));
    expect(() => parseCloudSemanticExecutionRequestBody(body)).not.toThrow();
    expect(new TextEncoder().encode(body).byteLength + MAX_PUBLIC_SEMANTIC_BODY_BYTES).toBeLessThan(
      DEFAULT_CLOUD_SEMANTIC_EXECUTION_LIMITS.maxBodyBytes,
    );
  });

  it("logs only that visibility applied and how many constraints, never their values", () => {
    const projection = redactCloudSemanticExecutionRequest(
      validateCloudSemanticExecutionRequest(
        request({ fieldVisibility: visibility, constraints: [constraint] }),
      ),
    );
    expect(projection).toMatchObject({ fieldVisibilityPresent: true, constraintCount: 1 });
    expect(JSON.stringify(projection)).not.toContain("acct-7");
    expect(JSON.stringify(projection)).not.toContain("region");
  });

  describe("expression extension 2 (RFC 0015)", () => {
    const extension2 = {
      kind: "dataset",
      dataset: "orders",
      dimensions: ["status", "tier"],
      measures: ["revenue", "customer.count"],
      orderBy: [{ field: "revenue", direction: "desc" }],
      by: "hour",
      segments: ["enterprise"],
      calculations: [{ name: "revenueShare", share: { measure: "revenue" } }],
      limitBy: { n: 3, by: ["status"] },
      other: { dimension: "tier", n: 5, measure: "revenue" },
    };

    it("accepts every extension 2 field, whatever the release's contract version", () => {
      // The data plane checks the operation against the dataset; the envelope
      // only parses it, under the widest extension.
      const validated = validateCloudSemanticExecutionRequest(request({ operation: extension2 }));
      expect(validated.operation).toMatchObject({
        segments: ["enterprise"],
        by: "hour",
        limitBy: { n: 3, by: ["status"] },
      });
      expect((validated.operation as { calculations?: unknown[] }).calculations).toHaveLength(1);
      expect(validated).not.toHaveProperty("expressionExtension");
    });

    it("still refuses a malformed extension 2 field", () => {
      expect(
        codeOf(() =>
          validateCloudSemanticExecutionRequest(
            request({ operation: { ...extension2, calculations: [{ name: "x" }] } }),
          ),
        ),
      ).toBe("HQ_EXEC_OPERATION_INVALID");
    });
  });
});

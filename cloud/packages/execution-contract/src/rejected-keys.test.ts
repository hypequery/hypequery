import { describe, expect, it } from "vitest";
import { validateCloudSemanticCompileResponse } from "./compile.js";
import { parseCloudConnectionQueryRequestBody } from "./connection-query.js";
import { CloudExecutionContractError } from "./errors.js";
import { validateCloudSemanticExecutionRequest } from "./request.js";
import { validateCloudSemanticExecutionResponse } from "./response.js";

// An object key is the caller's text, like any value: it can carry a secret,
// newlines, or most of the body. A refusal names where the fault is, never the
// key itself.
const KEY = "customer-secret\nkey";

function refusal(run: () => unknown): CloudExecutionContractError {
  try {
    run();
  } catch (error) {
    if (error instanceof CloudExecutionContractError) return error;
    throw error;
  }
  throw new Error("expected a CloudExecutionContractError");
}

function expectKeyNotQuoted(run: () => unknown, code: string, path: string) {
  const refused = refusal(run);
  expect(refused.code).toBe(code);
  expect(refused.path).toBe(path);
  expect(refused.message).not.toContain("customer-secret");
}

const semanticRequest = {
  kind: "hypequery-cloud-semantic-execution",
  version: 2,
  requestId: "3f1d9c2e-5b4a-4c8d-9e7f-1a2b3c4d5e6f",
  target: { projectId: "project-1" },
  activationRevision: "a".repeat(64),
  principal: { subject: "credential-id", roles: ["analyst"], scopes: ["orders:read"] },
  operation: { kind: "dataset", dataset: "orders", measures: ["revenue"] },
};

const connectionQuery = {
  requestId: "req-1",
  target: { projectId: "project-1" },
  sql: "SELECT 1",
  maxBytes: 8_192,
  timeoutMs: 8_000,
};

describe("a refused key is never quoted", () => {
  it("in the semantic execution request", () => {
    expectKeyNotQuoted(
      () => validateCloudSemanticExecutionRequest({ ...semanticRequest, [KEY]: 1 }),
      "HQ_EXEC_UNKNOWN_FIELD",
      "$",
    );
    expectKeyNotQuoted(
      () =>
        validateCloudSemanticExecutionRequest({
          ...semanticRequest,
          target: { projectId: "project-1", [KEY]: 1 },
        }),
      "HQ_EXEC_UNKNOWN_FIELD",
      "target",
    );
  });

  it("in the compile and execution responses", () => {
    expectKeyNotQuoted(
      () => validateCloudSemanticCompileResponse({ ok: false, [KEY]: 1 }),
      "HQ_EXEC_UNKNOWN_FIELD",
      "$",
    );
    expectKeyNotQuoted(
      () => validateCloudSemanticExecutionResponse({ ok: false, [KEY]: 1 }),
      "HQ_EXEC_UNKNOWN_FIELD",
      "$",
    );
  });

  it("in the connection query request", () => {
    const parse = (body: object) => () =>
      parseCloudConnectionQueryRequestBody(JSON.stringify(body));
    expectKeyNotQuoted(parse({ ...connectionQuery, [KEY]: 1 }), "HQ_EXEC_UNKNOWN_FIELD", "$");
    expectKeyNotQuoted(
      parse({ ...connectionQuery, target: { projectId: "project-1", [KEY]: 1 } }),
      "HQ_EXEC_UNKNOWN_FIELD",
      "$.target",
    );
    expectKeyNotQuoted(
      parse({ ...connectionQuery, settings: { [KEY]: "1" } }),
      "HQ_EXEC_BODY_INVALID",
      "$.settings",
    );
    expectKeyNotQuoted(
      parse({ ...connectionQuery, params: { [KEY]: "1" } }),
      "HQ_EXEC_BODY_INVALID",
      "$.params",
    );
  });
});

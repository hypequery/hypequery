import { describe, expect, it } from "vitest";
import { parseCloudConnectionQueryRequestBody } from "./connection-query.js";
import { CloudExecutionContractError } from "./errors.js";
import { validateCloudSemanticExecutionRequest } from "./request.js";

function semantic(projectId: unknown) {
  return validateCloudSemanticExecutionRequest({
    kind: "hypequery-cloud-semantic-execution",
    version: 2,
    requestId: "3f1d9c2e-5b4a-4c8d-9e7f-1a2b3c4d5e6f",
    target: { projectId },
    activationRevision: "a".repeat(64),
    principal: { subject: "credential-id", roles: ["analyst"], scopes: ["orders:read"] },
    operation: { kind: "dataset", dataset: "orders", measures: ["revenue"] },
  }).target.projectId;
}

function connection(projectId: unknown) {
  return parseCloudConnectionQueryRequestBody(
    JSON.stringify({
      requestId: "req-1",
      target: { projectId },
      sql: "SELECT 1",
      maxBytes: 8_192,
      timeoutMs: 8_000,
    }),
  ).target.projectId;
}

function refused(run: () => unknown): boolean {
  try {
    run();
  } catch (error) {
    if (error instanceof CloudExecutionContractError) return true;
    throw error;
  }
  return false;
}

// Both envelopes name the same app database project, so an ID that one
// accepts the other must accept too.
describe("one project ID rule for every envelope", () => {
  it.each([
    "project-1",
    "3f1d9c2e-5b4a-4c8d-9e7f-1a2b3c4d5e6f",
    "project é",
    "imported/2019 project",
    "x".repeat(256),
    "é".repeat(128),
  ])("both accept the opaque ID %j unchanged", (projectId) => {
    expect(semantic(projectId)).toBe(projectId);
    expect(connection(projectId)).toBe(projectId);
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
  ])("both refuse %j", (projectId) => {
    expect(refused(() => semantic(projectId))).toBe(true);
    expect(refused(() => connection(projectId))).toBe(true);
  });
});

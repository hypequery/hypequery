import { afterEach, beforeEach, expect, it, vi } from "vitest";

/** What a member's own agent gets when a dataset is limited to groups they aren't in. */

vi.mock("@/db", () => ({ db: {} }));
vi.mock("@/lib/gateway/all-customers-audit", () => ({ recordAllCustomersRead: vi.fn() }));
vi.mock("@/lib/request-logs/gateway-recorder", () => ({
  createGatewayInvocationRecord: ({ requestId }: { requestId: string }) => ({
    requestId,
    finish: async () => null,
  }),
}));
vi.mock("@/lib/limits/shared-limiter", async (original) => ({
  ...(await original<object>()),
  datasetExecutionLimiter: {
    acquire: async () => ({ allowed: true, release: () => undefined }),
  },
}));
vi.mock("@/lib/semantic-draft/evidence/ledger-store", () => ({
  readPublishedLedger: vi.fn(async () => {
    throw new Error("A limited member is given no notes about the model.");
  }),
}));
vi.mock("@/lib/customer-context/store", () => ({
  readCustomerContext: async () => ({ allCustomers: null, customer: null }),
}));

import type { ActiveDeploymentContract } from "@/lib/control-plane/active-contract";
import { ORDERS, PAYROLL, release, VISITS } from "@/lib/dataset-access/dataset-access.fixture";
import { limitsAgainst } from "@/lib/dataset-access/limits-against";
import type { McpPrincipalContext } from "./authorization";
import { createTargetDataExecutor } from "./target-executor";

const snapshot = {
  deployment: release(PAYROLL, ORDERS, VISITS),
  activationRevision: "a".repeat(64),
  releaseIdentity: "b".repeat(64),
} as unknown as ActiveDeploymentContract;
const member = {
  projectId: "p1",
  actor: { kind: "session", userId: "u1" },
  user: { userId: "u1" },
  principal: { subject: "u1", roles: [], scopes: [] },
  allCustomers: true,
} as unknown as McpPrincipalContext;
const apiKey = {
  projectId: "p1",
  actor: { kind: "credential", credentialId: "key" },
  principal: { subject: "key", roles: [], scopes: [] },
} as unknown as McpPrincipalContext;

const sent = vi.fn();
const tools = (principal: McpPrincipalContext) =>
  createTargetDataExecutor({
    request: new Request("https://cloud.example/mcp"),
    target: { project: "acme:analytics", environment: "production" } as never,
    snapshot,
    principal,
    signal: new AbortController().signal,
  });
const call = async (principal: McpPrincipalContext, tool: string, args = {}) =>
  JSON.stringify(await (await tools(principal)).callTool(tool, args));

beforeEach(() => {
  sent.mockReset();
  vi.stubEnv("HYPEQUERY_EXECUTOR_URL", "http://executor.internal");
  vi.stubEnv("HYPEQUERY_EXECUTOR_TOKEN", "executor-token-that-is-long-enough-to-pass");
  vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
    sent(JSON.parse(String(init.body)));
    return Response.json({
      ok: false,
      failure: {
        kind: "hypequery-semantic-invocation-failure",
        version: 1,
        activationRevision: snapshot.activationRevision,
        category: "not-found",
        code: "HQ_SEMANTIC_NOT_PUBLISHED",
        message: "The requested target was not found.",
        path: "$.operation",
        relist: true,
        retryable: false,
      },
    });
  });
  vi.mocked(limitsAgainst)
    .mockReset()
    .mockResolvedValue([{ id: "l1", name: "payroll", tables: ["hr.payroll"], known: [] }]);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.mocked(limitsAgainst).mockReset().mockResolvedValue([]);
});

it("doesn't list or describe the dataset, whatever a list cached for someone else holds", async () => {
  expect(await call(apiKey, "list_datasets")).toContain("payroll");
  vi.mocked(limitsAgainst).mockResolvedValueOnce([]);
  expect(await call(member, "list_datasets")).toContain("payroll");
  // The same member a moment later, out of the group: no list made earlier is reused.
  const limited = await call(member, "list_datasets");
  expect(limited).toContain("visits");
  expect(limited).not.toContain("pay");
  const named = async (name: string) =>
    (await call(member, "get_dataset_schema", { dataset: name }))
      .replaceAll(name, "X")
      .replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, "id");
  expect(await named("payroll")).toBe(await named("made_up"));
  expect(await named("orders")).not.toContain("pay");
});

it("sends every query with only the open datasets for the data plane to enforce", async () => {
  await call(member, "query_dataset", { dataset: "payroll", measures: ["total"] });
  await call(member, "query_dataset", { dataset: "orders", dimensions: ["pay.region"] });
  expect(sent).toHaveBeenCalledTimes(2);
  for (const [envelope] of sent.mock.calls)
    expect(Object.keys(envelope.fieldVisibility.datasets)).toEqual(["orders", "visits"]);
});

it("reads a refusal as an unknown dataset, even where the release exposes no endpoint", async () => {
  const refused = await call(member, "query_dataset", { dataset: "payroll", measures: ["total"] });
  expect(refused).not.toContain("NOT_PUBLISHED");
});

it("leaves an API key exactly as it was", async () => {
  await call(apiKey, "query_dataset", { dataset: "payroll", measures: ["total"] });
  expect(sent.mock.calls[0]![0]).not.toHaveProperty("fieldVisibility");
  expect(limitsAgainst).not.toHaveBeenCalled();
});

it("leaves a customer's user on their permission set, which limits don't touch", async () => {
  const endUser = {
    projectId: "p1",
    actor: { kind: "credential", credentialId: "key" },
    principal: { subject: "ann", roles: [], scopes: [] },
    tenantId: "northwind",
    allowedDatasets: new Set(["payroll"]),
    endUser: {
      subject: "ann",
      permissionSetId: "ps",
      permission: { payroll: { dimensions: "*", measures: "*" } },
      constraints: [],
    },
  } as unknown as McpPrincipalContext;
  await call(endUser, "query_dataset", { dataset: "payroll", measures: ["total"] });
  expect(Object.keys(sent.mock.calls[0]![0].fieldVisibility.datasets)).toEqual(["payroll"]);
  expect(limitsAgainst).not.toHaveBeenCalled();
});

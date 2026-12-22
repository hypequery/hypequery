import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Decision 0022 §2: every customer at once is a member's read in the app only.
 * Each path that serves a customer (an API key, an embed or minted end-user
 * token, a browser session on the public route) is sent every way a caller
 * could try to ask for it, and none may reach the executor with it.
 */

const mocks = vi.hoisted(() => ({
  acquire: vi.fn(),
  authenticateEndUserRequest: vi.fn(),
  authenticateGatewayCredential: vi.fn(),
  createGatewayInvocationRecord: vi.fn(),
  dispatchDatasetRequest: vi.fn(),
  getSession: vi.fn(),
  isEndUserRequest: vi.fn(),
  isSameOriginRequest: vi.fn(),
  resolveDeploymentTargetAccess: vi.fn(),
}));

vi.mock("@/auth", () => ({ auth: { api: { getSession: mocks.getSession } } }));
vi.mock("@/lib/control-plane/access", () => ({
  resolveDeploymentTargetAccess: mocks.resolveDeploymentTargetAccess,
}));
vi.mock("@/lib/gateway/dataset-dispatch", () => ({
  dispatchDatasetRequest: mocks.dispatchDatasetRequest,
}));
vi.mock("@/lib/limits/execution-limiter", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/limits/execution-limiter")>()),
  cloudGatewayExecutionLimiter: { acquire: mocks.acquire },
}));
vi.mock("@/lib/limits/shared-limiter", () => ({
  gatewayExecutionLimiter: { acquire: mocks.acquire },
  datasetExecutionLimiter: { acquire: mocks.acquire },
}));
vi.mock("@/lib/gateway-credentials/store", () => ({
  authenticateGatewayCredential: mocks.authenticateGatewayCredential,
}));
vi.mock("@/lib/end-user-auth/request", () => ({
  authenticateEndUserRequest: mocks.authenticateEndUserRequest,
  isEndUserRequest: mocks.isEndUserRequest,
  refuseEndUserRequest: vi.fn(),
}));
vi.mock("@/lib/http/same-origin", () => ({ isSameOriginRequest: mocks.isSameOriginRequest }));
vi.mock("@/lib/embed-access/disabled-tenant", () => ({ isTenantDisabled: async () => false }));
vi.mock("@/lib/request-logs/gateway-recorder", () => ({
  createGatewayInvocationRecord: mocks.createGatewayInvocationRecord,
}));
vi.mock("@/lib/request-logs/access-refusal-recorder", () => ({ recordAccessRefusal: vi.fn() }));

import { issueGatewayCredentialToken } from "@/lib/gateway-credentials/token";
import { handleExecuteRequest } from "./execute-handler";

const target = { project: "acme:analytics", environment: "production" };
const snapshot = {
  deployment: {
    kind: "hypequery-deployment",
    version: 2,
    datasets: [
      {
        name: "orders",
        dimensions: [],
        measures: [],
        relationships: [],
        endpoint: { path: "/api/analytics/orders" },
      },
    ],
  },
  activationRevision: "a".repeat(64),
  releaseIdentity: "r".repeat(64),
};
const context = { target, readSnapshot: async () => snapshot } as never;
const path = ["api", "analytics", "orders"];

/** Every way a caller might ask for every customer: headers, and fields in the body. */
function asking(headers: Record<string, string>) {
  return new Request("https://cloud.hypequery.com/api/analytics/orders", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-hypequery-customers": "all",
      "x-hypequery-tenant-scope": "all",
      "x-hypequery-caller": "member",
      ...headers,
    },
    body: JSON.stringify({ customers: "all", caller: "member", measures: ["revenue"] }),
  });
}

async function sentToExecutor() {
  expect(mocks.dispatchDatasetRequest).toHaveBeenCalledTimes(1);
  return mocks.dispatchDatasetRequest.mock.calls[0]![0] as Record<string, unknown>;
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.acquire.mockReturnValue({ allowed: true, release: vi.fn() });
  mocks.createGatewayInvocationRecord.mockReturnValue({ finish: vi.fn() });
  mocks.dispatchDatasetRequest.mockResolvedValue(Response.json({ data: [] }));
  mocks.isEndUserRequest.mockReturnValue(false);
  mocks.isSameOriginRequest.mockReturnValue(false);
});

describe("every customer at once never reaches a customer's path (decision 0022 §2)", () => {
  it("an API key", async () => {
    mocks.authenticateGatewayCredential.mockResolvedValue({
      projectId: "project-id",
      credentialId: "credential-id",
      roles: [],
      scopes: [],
      tenantAuthority: { kind: "trusted-server" },
    });
    await handleExecuteRequest(
      asking({
        authorization: `Bearer ${issueGatewayCredentialToken().token}`,
        "x-hypequery-tenant-id": "customer-42",
      }),
      path,
      context,
    );
    const sent = await sentToExecutor();
    expect(sent).not.toHaveProperty("customers");
    expect(sent.tenantId).toBe("customer-42");
  });

  it("an embed or minted end-user token", async () => {
    mocks.isEndUserRequest.mockReturnValue(true);
    mocks.authenticateEndUserRequest.mockResolvedValue({
      ok: true,
      principal: { subject: "end-user", roles: [], scopes: [] },
      tenantId: "customer-42",
      constraints: [],
      permissionSet: { datasets: { orders: { dimensions: "*", measures: "*" } } },
      credential: { projectId: "project-id", credentialId: "credential-id" },
      subject: "end-user",
    });
    await handleExecuteRequest(asking({ authorization: "Bearer end-user-token" }), path, context);
    const sent = await sentToExecutor();
    expect(sent).not.toHaveProperty("customers");
    expect(sent.tenantId).toBe("customer-42");
  });

  it("a member's browser session on the public route", async () => {
    mocks.isSameOriginRequest.mockReturnValue(true);
    mocks.getSession.mockResolvedValue({ user: { id: "user-id" } });
    mocks.resolveDeploymentTargetAccess.mockResolvedValue({
      projectId: "project-id",
      organizationId: "org-id",
      role: "owner",
    });
    await handleExecuteRequest(asking({}), path, context);
    const sent = await sentToExecutor();
    // Even an Owner, who holds the capability: the public route never asks for it.
    expect(sent).not.toHaveProperty("customers");
    expect(sent.tenantId).toBeUndefined();
  });
});

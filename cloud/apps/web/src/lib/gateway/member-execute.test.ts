import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  acquire: vi.fn(),
  createGatewayInvocationRecord: vi.fn(),
  dbExecute: vi.fn(),
  dispatchDatasetRequest: vi.fn(),
  getSession: vi.fn(),
  isSameOriginRequest: vi.fn(),
  resolveDeploymentTargetAccess: vi.fn(),
}));

vi.mock("@/auth", () => ({ auth: { api: { getSession: mocks.getSession } } }));
vi.mock("@/db", () => ({ db: { execute: mocks.dbExecute } }));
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
vi.mock("@/lib/gateway-credentials/store", () => ({ authenticateGatewayCredential: vi.fn() }));
vi.mock("@/lib/http/same-origin", () => ({ isSameOriginRequest: mocks.isSameOriginRequest }));
vi.mock("@/lib/request-logs/gateway-recorder", () => ({
  createGatewayInvocationRecord: mocks.createGatewayInvocationRecord,
}));

import { handleMemberExecuteRequest } from "./execute-handler";

const target = { project: "acme:analytics", environment: "production" };
const snapshot = {
  deployment: {
    kind: "hypequery-deployment",
    version: 2,
    datasets: [{ name: "orders", endpoint: { path: "/api/analytics/orders" } }],
  },
  activationRevision: "a".repeat(64),
  releaseIdentity: "r".repeat(64),
};
const context = { target, readSnapshot: async () => snapshot } as never;
const path = ["api", "analytics", "orders"];

function request(headers: Record<string, string> = {}) {
  return new Request("https://cloud.hypequery.com/api/analytics/orders", {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: "{}",
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.resolveDeploymentTargetAccess.mockResolvedValue({
    projectId: "project-id",
    organizationId: "org-id",
    role: "admin",
  });
  mocks.acquire.mockReturnValue({ allowed: true, release: vi.fn() });
  mocks.createGatewayInvocationRecord.mockReturnValue({ finish: vi.fn() });
  mocks.dispatchDatasetRequest.mockResolvedValue(Response.json({ data: [] }));
});

describe("handleMemberExecuteRequest", () => {
  it("runs as the member with their live role, as their own session would", async () => {
    const response = await handleMemberExecuteRequest(request(), path, context, {
      userId: "user-id",
    });

    expect(response.status).toBe(200);
    expect(mocks.resolveDeploymentTargetAccess).toHaveBeenCalledWith(
      { kind: "session", userId: "user-id" },
      target,
    );
    expect(mocks.dispatchDatasetRequest).toHaveBeenCalledWith(
      expect.objectContaining({
        projectId: "project-id",
        principal: { subject: "user-id", roles: ["admin"], scopes: [] },
        tenantId: undefined,
        constraints: [],
      }),
    );
    expect(mocks.createGatewayInvocationRecord).toHaveBeenCalledWith(
      expect.objectContaining({ actorKind: "session", actorId: "user-id", tenantId: undefined }),
      { endUserSubject: undefined },
    );
    // Already authenticated by the caller: no session lookup, no origin check.
    expect(mocks.getSession).not.toHaveBeenCalled();
    expect(mocks.isSameOriginRequest).not.toHaveBeenCalled();
  });

  it("never takes a tenant or a credential from the request", async () => {
    await handleMemberExecuteRequest(
      request({ "x-hypequery-tenant-id": "northwind", authorization: "Bearer hqgw_v1_x" }),
      path,
      context,
      { userId: "user-id" },
    );
    expect(mocks.dispatchDatasetRequest).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantId: undefined,
        principal: expect.objectContaining({ subject: "user-id" }),
      }),
    );
  });

  it("answers 404 for a member who can't reach the project, before any query", async () => {
    mocks.resolveDeploymentTargetAccess.mockResolvedValue(undefined);
    const response = await handleMemberExecuteRequest(request(), path, context, {
      userId: "stranger",
    });
    expect(response.status).toBe(404);
    expect(mocks.dispatchDatasetRequest).not.toHaveBeenCalled();
  });

  describe("every customer at once (decision 0022)", () => {
    it("asks for every customer only when the app's own code passes it", async () => {
      await handleMemberExecuteRequest(
        request(),
        path,
        context,
        { userId: "user-id" },
        {
          customers: "all",
        },
      );
      expect(mocks.dispatchDatasetRequest).toHaveBeenCalledWith(
        expect.objectContaining({ customers: "all", tenantId: undefined, constraints: [] }),
      );
      // Logged as every customer; metering sees no tenant.
      expect(mocks.createGatewayInvocationRecord).toHaveBeenCalledWith(
        expect.objectContaining({ allCustomers: true, tenantId: undefined }),
        { endUserSubject: undefined },
      );
      // The member's first read across customers today goes to the audit log.
      await vi.waitFor(() => expect(mocks.dbExecute).toHaveBeenCalledTimes(1));
    });

    it("never takes it from the request", async () => {
      await handleMemberExecuteRequest(
        request({ "x-hypequery-tenant-scope": "all", "x-hypequery-customers": "all" }),
        path,
        context,
        { userId: "user-id" },
      );
      expect(mocks.dispatchDatasetRequest.mock.calls[0]![0]).not.toHaveProperty("customers");
      expect(mocks.dbExecute).not.toHaveBeenCalled();
    });

    it("refuses a member whose role can't see every customer, before any query", async () => {
      mocks.resolveDeploymentTargetAccess.mockResolvedValue({
        projectId: "project-id",
        organizationId: "org-id",
        role: null,
      });
      const response = await handleMemberExecuteRequest(
        request(),
        path,
        context,
        { userId: "user-id" },
        { customers: "all" },
      );
      expect(response.status).toBe(403);
      expect(await response.json()).toMatchObject({
        error: { code: "HQ_CLOUD_GATEWAY_ALL_CUSTOMERS_FORBIDDEN" },
      });
      expect(mocks.dispatchDatasetRequest).not.toHaveBeenCalled();
    });
  });
});

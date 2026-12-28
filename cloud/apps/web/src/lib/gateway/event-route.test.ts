import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * AN-V3: the events route runs through the execute handler's callers,
 * admission and request log, and only its dispatch differs.
 */

const mocks = vi.hoisted(() => ({
  acquire: vi.fn(),
  createGatewayInvocationRecord: vi.fn(),
  dispatchDatasetRequest: vi.fn(),
  dispatchEventRequest: vi.fn(),
  getSession: vi.fn(),
  isSameOriginRequest: vi.fn(),
  resolveDeploymentTargetAccess: vi.fn(),
}));

vi.mock("@/auth", () => ({ auth: { api: { getSession: mocks.getSession } } }));
vi.mock("@/db", () => ({ db: { execute: vi.fn() } }));
vi.mock("@/lib/control-plane/access", () => ({
  resolveDeploymentTargetAccess: mocks.resolveDeploymentTargetAccess,
}));
vi.mock("@/lib/gateway/dataset-dispatch", () => ({
  dispatchDatasetRequest: mocks.dispatchDatasetRequest,
}));
vi.mock("@/lib/gateway/event-dispatch", () => ({
  dispatchEventRequest: mocks.dispatchEventRequest,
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

import { handleExecuteRequest, handleMemberExecuteRequest } from "./execute-handler";

const target = { project: "acme:analytics", environment: "production" };
const snapshot = {
  deployment: {
    kind: "hypequery-deployment",
    version: 2,
    datasets: [
      {
        name: "activity",
        events: { entity: "userId" },
        endpoint: { path: "/activity" },
      },
    ],
  },
  activationRevision: "a".repeat(64),
  releaseIdentity: "r".repeat(64),
};
const events = { target, readSnapshot: async () => snapshot, operation: "events" } as never;
const path = ["activity"];

function request(headers: Record<string, string> = {}) {
  return new Request("https://cloud.hypequery.com/api/gateway/acme/events/activity", {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify({ kind: "funnel" }),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.resolveDeploymentTargetAccess.mockResolvedValue({
    projectId: "project-id",
    organizationId: "org-id",
    role: "viewer",
  });
  mocks.isSameOriginRequest.mockReturnValue(true);
  mocks.acquire.mockReturnValue({ allowed: true, release: vi.fn() });
  mocks.createGatewayInvocationRecord.mockReturnValue({ finish: vi.fn() });
  mocks.dispatchEventRequest.mockResolvedValue(Response.json({ data: [] }));
});

describe("the events route (AN-V3)", () => {
  it("runs a member's funnel through the event dispatch, never the dataset one", async () => {
    const response = await handleMemberExecuteRequest(request(), path, events, {
      userId: "user-id",
    });
    expect(response.status).toBe(200);
    expect(mocks.dispatchDatasetRequest).not.toHaveBeenCalled();
    expect(mocks.dispatchEventRequest).toHaveBeenCalledWith(
      expect.objectContaining({
        projectId: "project-id",
        dataset: expect.objectContaining({ name: "activity" }),
        principal: { subject: "user-id", roles: ["viewer"], scopes: [] },
        tenantId: undefined,
        constraints: [],
      }),
    );
    // Logged and metered like any other execution.
    expect(mocks.createGatewayInvocationRecord).toHaveBeenCalledWith(
      expect.objectContaining({
        actorKind: "session",
        actorId: "user-id",
        path: "/activity",
        // Its own operation in request history and metering, not a dataset query.
        operation: "event-query",
      }),
      { endUserSubject: undefined },
    );
  });

  it("refuses a request with no session or credential before any dispatch", async () => {
    mocks.getSession.mockResolvedValue(null);
    const response = await handleExecuteRequest(request(), path, events);
    expect(response.status).toBe(401);
    expect(mocks.dispatchEventRequest).not.toHaveBeenCalled();
  });

  it("refuses a cross-origin browser request", async () => {
    mocks.isSameOriginRequest.mockReturnValue(false);
    const crossOrigin = request();
    crossOrigin.headers.set("origin", "https://evil.example");
    const response = await handleExecuteRequest(crossOrigin, path, events);
    expect(response.status).toBe(403);
    expect(mocks.dispatchEventRequest).not.toHaveBeenCalled();
  });

  it("answers 404 for a member who can't reach the project", async () => {
    mocks.getSession.mockResolvedValue({ user: { id: "stranger" } });
    mocks.resolveDeploymentTargetAccess.mockResolvedValue(undefined);
    const response = await handleExecuteRequest(request(), path, events);
    expect(response.status).toBe(404);
    expect(mocks.dispatchEventRequest).not.toHaveBeenCalled();
  });

  it("lets only members who manage keys name a customer", async () => {
    mocks.getSession.mockResolvedValue({ user: { id: "user-id" } });
    const refused = await handleExecuteRequest(
      request({ "x-hypequery-tenant-id": "northwind" }),
      path,
      events,
    );
    expect(refused.status).toBe(403);
    expect(mocks.dispatchEventRequest).not.toHaveBeenCalled();

    mocks.resolveDeploymentTargetAccess.mockResolvedValue({
      projectId: "project-id",
      organizationId: "org-id",
      role: "admin",
    });
    await handleExecuteRequest(request({ "x-hypequery-tenant-id": "northwind" }), path, events);
    expect(mocks.dispatchEventRequest).toHaveBeenCalledWith(
      expect.objectContaining({ tenantId: "northwind" }),
    );
  });

  it("never takes a tenant from the request on the member path", async () => {
    await handleMemberExecuteRequest(
      request({ "x-hypequery-tenant-id": "northwind" }),
      path,
      events,
      { userId: "user-id" },
    );
    expect(mocks.dispatchEventRequest).toHaveBeenCalledWith(
      expect.objectContaining({ tenantId: undefined }),
    );
  });

  it("answers 404 for a path no dataset serves", async () => {
    const response = await handleMemberExecuteRequest(request(), ["nothing"], events, {
      userId: "user-id",
    });
    expect(response.status).toBe(404);
    expect(mocks.dispatchEventRequest).not.toHaveBeenCalled();
  });

  it("keeps the execute route on the dataset dispatch", async () => {
    mocks.dispatchDatasetRequest.mockResolvedValue(Response.json({ data: [] }));
    await handleMemberExecuteRequest(
      request(),
      path,
      { target, readSnapshot: async () => snapshot } as never,
      { userId: "user-id" },
    );
    expect(mocks.dispatchDatasetRequest).toHaveBeenCalledTimes(1);
    expect(mocks.dispatchEventRequest).not.toHaveBeenCalled();
  });
});

import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  acquire: vi.fn(),
  createGatewayInvocationRecord: vi.fn(),
  current: vi.fn(),
  dispatchDatasetRequest: vi.fn(),
  getSession: vi.fn(),
  handleMcpPost: vi.fn(),
  hasClickHouseConnection: vi.fn(),
  isSameOriginRequest: vi.fn(),
  readDraft: vi.fn(),
  resolveDeploymentTargetAccess: vi.fn(),
  createCloudGatewayMeta: vi.fn(),
}));

vi.mock("@/auth", () => ({ auth: { api: { getSession: mocks.getSession } } }));
vi.mock("@/lib/clickhouse/connection-store", () => ({
  hasClickHouseConnection: mocks.hasClickHouseConnection,
}));
vi.mock("@/lib/control-plane/access", () => ({
  resolveDeploymentTargetAccess: mocks.resolveDeploymentTargetAccess,
}));
vi.mock("@/lib/control-plane/active-contract", () => ({
  readActiveDeploymentContract: mocks.current,
}));
vi.mock("@/lib/control-plane/drafts", () => ({ readDraftDeploymentContract: mocks.readDraft }));
vi.mock("@/lib/endpoints/gateway-contract", () => ({
  createCloudGatewayMeta: mocks.createCloudGatewayMeta,
  createCloudGatewayRegistry: vi.fn(),
}));
vi.mock("@/lib/gateway/dataset-dispatch", () => ({
  dispatchDatasetRequest: mocks.dispatchDatasetRequest,
}));
vi.mock("@/lib/limits/execution-limiter", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/limits/execution-limiter")>()),
  cloudGatewayExecutionLimiter: { acquire: mocks.acquire },
}));
vi.mock("@/lib/execution/executor-destination", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/execution/executor-destination")>()),
  isExecutionPoolConfigured: () => true,
}));
vi.mock("@/lib/gateway-credentials/store", () => ({ authenticateGatewayCredential: vi.fn() }));
vi.mock("@/lib/gateway-credentials/token", () => ({ extractGatewayBearerToken: () => null }));
vi.mock("@/lib/http/same-origin", () => ({ isSameOriginRequest: mocks.isSameOriginRequest }));
vi.mock("@/lib/request-logs/gateway-recorder", () => ({
  createGatewayInvocationRecord: mocks.createGatewayInvocationRecord,
}));
vi.mock("@/lib/mcp/route-handler", () => ({
  handleMcpPost: mocks.handleMcpPost,
  handleMcpGet: vi.fn(),
  handleMcpDelete: vi.fn(),
  handleMcpOptions: vi.fn(),
}));

import { GET as draftMeta } from "./[resource]/route";
import { POST as draftExecute } from "./execute/[...path]/route";
import { POST as draftMcp } from "./mcp/route";
import { GET as liveMeta } from "../../[resource]/route";
import { POST as liveExecute } from "../../execute/[...path]/route";

const DRAFT_ID = "0b0c1d2e-3f40-4a51-8b62-73849a5b6c7d";
const RELEASE = "d".repeat(64);
const ACTIVATION = "a".repeat(64);
const deployment = {
  kind: "hypequery-deployment",
  version: 2,
  datasets: [{ name: "orders", endpoint: { path: "/api/analytics/health" } }],
};
const draft = {
  deployment,
  releaseIdentity: RELEASE,
  activationRevision: RELEASE,
  draftId: DRAFT_ID,
  target: { project: "acme:analytics", environment: "production" },
  projectId: "project-id",
};

const base = "https://cloud.hypequery.com/api/gateway/acme%3Aanalytics";
const post = (path: string) =>
  new Request(`${base}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: "https://cloud.hypequery.com" },
    body: "{}",
  });
const params = <T extends object>(extra: T) => ({
  params: Promise.resolve({ project: "acme:analytics", ...extra }),
});
const executeContext = (draftId = DRAFT_ID) =>
  params({ draftId, path: ["api", "analytics", "health"] });

beforeEach(() => {
  vi.clearAllMocks();
  mocks.readDraft.mockImplementation(async (project: string, id: string) =>
    project === "acme:analytics" && id === DRAFT_ID ? draft : undefined,
  );
  mocks.getSession.mockResolvedValue({ user: { id: "user-id" } });
  mocks.isSameOriginRequest.mockReturnValue(true);
  mocks.resolveDeploymentTargetAccess.mockResolvedValue({ projectId: "project-id" });
  mocks.acquire.mockReturnValue({ allowed: true, release: vi.fn() });
  mocks.createGatewayInvocationRecord.mockReturnValue({
    requestId: "request-id",
    finish: vi.fn(),
  });
  mocks.dispatchDatasetRequest.mockResolvedValue(Response.json({ ok: true }));
  mocks.hasClickHouseConnection.mockResolvedValue(true);
  mocks.createCloudGatewayMeta.mockReturnValue({ meta: true });
  mocks.current.mockResolvedValue({
    deployment,
    activationRevision: ACTIVATION,
    releaseIdentity: "c".repeat(64),
  });
});

describe("draft execute route", () => {
  it("serves the draft release against its project", async () => {
    const response = await draftExecute(
      post(`/draft/${DRAFT_ID}/execute/api/analytics/health`),
      executeContext(),
    );
    expect(response.status).toBe(200);
    expect(mocks.current).not.toHaveBeenCalled();
    expect(mocks.resolveDeploymentTargetAccess).toHaveBeenCalledWith(
      { kind: "session", userId: "user-id" },
      draft.target,
    );
    expect(mocks.dispatchDatasetRequest).toHaveBeenCalledWith(
      expect.objectContaining({
        draftId: DRAFT_ID,
        activationRevision: RELEASE,
        projectId: "project-id",
      }),
    );
    expect(mocks.createGatewayInvocationRecord).toHaveBeenCalledWith(
      expect.objectContaining({ draftId: DRAFT_ID, projectId: "project-id" }),
      { endUserSubject: undefined },
    );
  });

  it("answers an unknown, malformed or other-project draft with 404 before auth", async () => {
    for (const id of ["1b0c1d2e-3f40-4a51-8b62-73849a5b6c7d", "meta", "not-a-uuid"]) {
      const response = await draftExecute(post(`/draft/${id}/execute/x`), executeContext(id));
      expect(response.status).toBe(404);
    }
    const other = await draftExecute(post(`/draft/${DRAFT_ID}/execute/x`), {
      params: Promise.resolve({ project: "other:project", draftId: DRAFT_ID, path: ["x"] }),
    });
    expect(other.status).toBe(404);
    expect(mocks.getSession).not.toHaveBeenCalled();
    expect(mocks.dispatchDatasetRequest).not.toHaveBeenCalled();
  });

  it("leaves live traffic without a draft id, even with a draft saved", async () => {
    const response = await liveExecute(post("/execute/api/analytics/health"), {
      params: Promise.resolve({
        project: "acme:analytics",
        path: ["api", "analytics", "health"],
      }),
    });
    expect(response.status).toBe(200);
    expect(mocks.readDraft).not.toHaveBeenCalled();
    const input = mocks.dispatchDatasetRequest.mock.calls[0]![0];
    expect(input).not.toHaveProperty("draftId");
    expect(input.activationRevision).toBe(ACTIVATION);
    expect(mocks.createGatewayInvocationRecord.mock.calls[0]![0]).not.toHaveProperty("draftId");
  });
});

describe("draft meta route", () => {
  it("describes the draft contract", async () => {
    const response = await draftMeta(
      new Request(`${base}/draft/${DRAFT_ID}/meta`),
      params({ draftId: DRAFT_ID, resource: "meta" }),
    );
    expect(response.status).toBe(200);
    expect(mocks.current).not.toHaveBeenCalled();
    expect(mocks.createCloudGatewayMeta).toHaveBeenCalledWith(
      expect.objectContaining({ target: draft.target, snapshot: draft }),
    );
  });

  it("answers an unknown draft, or the string 'meta' as a draft id, with 404 before auth", async () => {
    for (const id of ["meta", "1b0c1d2e-3f40-4a51-8b62-73849a5b6c7d"]) {
      const response = await draftMeta(
        new Request(`${base}/draft/${id}/meta`),
        params({ draftId: id, resource: "meta" }),
      );
      expect(response.status).toBe(404);
    }
    expect(mocks.getSession).not.toHaveBeenCalled();
  });
});

describe("draft MCP route", () => {
  it("hands the handler the base target and the draft", async () => {
    mocks.handleMcpPost.mockResolvedValue(new Response(null, { status: 204 }));
    await draftMcp(post(`/draft/${DRAFT_ID}/mcp`), params({ draftId: DRAFT_ID }));
    const ctx = mocks.handleMcpPost.mock.calls[0]![1];
    expect(ctx).toMatchObject({ target: draft.target, draftId: DRAFT_ID });
    await expect(ctx.readSnapshot()).resolves.toBe(draft);
  });

  it("answers an unknown draft with the MCP 404 before the handler", async () => {
    const response = await draftMcp(post("/draft/nope/mcp"), params({ draftId: "nope" }));
    expect(response.status).toBe(404);
    expect(mocks.handleMcpPost).not.toHaveBeenCalled();
  });
});

describe("routing collisions", () => {
  // Next falls back to the dynamic [resource] sibling for a path the static
  // trees don't serve, so a route segment arriving as a resource name must be
  // the same 404 as any other unknown resource, before authentication.
  it.each(["draft", "execute", "mcp", "embed"])(
    "answers /p/%s as a resource with 404 before auth, never as a draft",
    async (segment) => {
      const response = await liveMeta(
        new Request(`${base}/${segment}`),
        params({ resource: segment }),
      );
      expect(response.status).toBe(404);
      expect(mocks.getSession).not.toHaveBeenCalled();
      expect(mocks.readDraft).not.toHaveBeenCalled();
    },
  );

  it("serves /p/meta for the project, with the project's protocol target", async () => {
    mocks.current.mockResolvedValue(undefined);
    const response = await liveMeta(new Request(`${base}/meta`), params({ resource: "meta" }));
    expect(response.status).toBe(200);
    expect(mocks.resolveDeploymentTargetAccess).toHaveBeenCalledWith(expect.anything(), {
      project: "acme:analytics",
      environment: "production",
    });
    expect(mocks.readDraft).not.toHaveBeenCalled();
  });

  it("no longer answers a former environment segment as a resource", async () => {
    const response = await liveMeta(
      new Request(`${base}/production`),
      params({ resource: "production" }),
    );
    expect(response.status).toBe(404);
  });
});

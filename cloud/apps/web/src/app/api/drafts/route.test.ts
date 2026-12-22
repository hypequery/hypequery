import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getDefaultDeploymentTarget: vi.fn(),
  getOrganizationRequestContext: vi.fn(),
  listProjectDrafts: vi.fn(),
  createWorkingDraft: vi.fn(),
}));

// The first-publish guard rereads the stored revision: unpublished unless a target says otherwise.
vi.mock("@/db", () => ({
  db: {
    select: () => ({
      from: () => ({ where: () => ({ limit: async () => [{ currentRevision: null }] }) }),
    }),
  },
}));

vi.mock("@/lib/deployments/versions", () => ({
  publishedRevisionForVersion: vi.fn(),
  parseVersionLabel: vi.fn(),
}));
vi.mock("@/lib/http/same-origin", () => ({ isSameOriginRequest: () => true }));
vi.mock("@/lib/clickhouse/test-connection", () => ({
  ClickHouseConnectionError: class extends Error {},
}));
vi.mock("@/lib/semantic-draft/draft/store", () => ({
  createWorkingDraft: mocks.createWorkingDraft,
  SemanticDraftNotFoundError: class extends Error {},
  SemanticDraftConflictError: class extends Error {},
  SemanticDraftConnectionError: class extends Error {},
  SemanticDraftReadOnlyError: class extends Error {},
}));
vi.mock("@/lib/deployments/draft-resource", () => ({ draftResourceError: vi.fn() }));
vi.mock("@/lib/control-plane/drafts", () => ({ validateDraftName: vi.fn() }));

vi.mock("@/lib/deployments/drafts", () => ({ listProjectDrafts: mocks.listProjectDrafts }));
vi.mock("@/lib/organizations/request-context", () => ({
  getOrganizationRequestContext: mocks.getOrganizationRequestContext,
}));
vi.mock("@/lib/projects/provisioning", () => ({
  getDefaultDeploymentTarget: mocks.getDefaultDeploymentTarget,
}));

import { GET, POST } from "./route";

describe("POST /api/drafts before the first publish", () => {
  const target = (currentRevision: string | null) => ({
    project: { id: "project-id", currentRevision },
    target: { project: "acme", environment: "production" },
  });
  const chatDraft = (createdByUserId: string) => ({
    id: "d1",
    name: "jolly-marten-96",
    source: "chat",
    createdByUserId,
  });
  const create = () =>
    POST(
      new Request("https://cloud.hypequery.com/api/drafts", {
        method: "POST",
        headers: { "content-type": "application/json", origin: "https://cloud.hypequery.com" },
        body: JSON.stringify({ name: "second-draft" }),
      }),
    );

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getOrganizationRequestContext.mockResolvedValue({
      session: { user: { id: "user-id" } },
      organization: { id: "org", slug: "acme" },
      membership: { role: "admin" },
    });
    mocks.createWorkingDraft.mockResolvedValue({
      deploymentDraftId: "d2",
      name: "second-draft",
      revision: 1,
      createdByUserId: "user-id",
    });
  });

  it("refuses a second chat draft while the project has never been published", async () => {
    mocks.getDefaultDeploymentTarget.mockResolvedValue(target(null));
    mocks.listProjectDrafts.mockResolvedValue([chatDraft("user-id")]);
    const response = await create();
    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toEqual({
      error:
        "Publish your first version before starting another draft. Keep working in jolly-marten-96.",
      code: "first-publish-pending",
    });
    expect(mocks.createWorkingDraft).not.toHaveBeenCalled();
  });

  it("creates the first working copy, and one beside another member's", async () => {
    mocks.getDefaultDeploymentTarget.mockResolvedValue(target(null));
    mocks.listProjectDrafts.mockResolvedValue([
      chatDraft("other-user"),
      { ...chatDraft("user-id"), id: "code", source: "code" },
    ]);
    expect((await create()).status).toBe(201);
    expect(mocks.createWorkingDraft).toHaveBeenCalledOnce();
  });

  it("creates drafts freely once the project has been published", async () => {
    mocks.getDefaultDeploymentTarget.mockResolvedValue(target("a".repeat(64)));
    mocks.listProjectDrafts.mockResolvedValue([chatDraft("user-id")]);
    expect((await create()).status).toBe(201);
    expect(mocks.listProjectDrafts).not.toHaveBeenCalled();
  });
});

describe("GET /api/drafts", () => {
  beforeEach(() => vi.clearAllMocks());

  it("requires an organisation", async () => {
    mocks.getOrganizationRequestContext.mockResolvedValue(null);
    expect((await GET(new Request("https://cloud.hypequery.com/api/drafts"))).status).toBe(401);
  });

  it("does not expose drafts to Analysts", async () => {
    mocks.getOrganizationRequestContext.mockResolvedValue({
      organization: { id: "org" },
      membership: { role: "analyst" },
    });
    expect((await GET(new Request("https://cloud.hypequery.com/api/drafts"))).status).toBe(403);
    expect(mocks.listProjectDrafts).not.toHaveBeenCalled();
  });

  it("lists the default project's drafts for any member", async () => {
    mocks.getOrganizationRequestContext.mockResolvedValue({
      organization: { id: "org" },
      membership: { role: "member" },
    });
    mocks.getDefaultDeploymentTarget.mockResolvedValue({ project: { id: "project-id" } });
    mocks.listProjectDrafts.mockResolvedValue([{ id: "d1" }]);
    const response = await GET(new Request("https://cloud.hypequery.com/api/drafts"));
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ drafts: [{ id: "d1" }] });
    expect(mocks.listProjectDrafts).toHaveBeenCalledWith("project-id", false);
  });
});

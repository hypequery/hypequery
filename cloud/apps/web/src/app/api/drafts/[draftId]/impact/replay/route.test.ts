import { beforeEach, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({
  authorize: vi.fn(),
  published: vi.fn(),
  draft: vi.fn(),
  replay: vi.fn(),
}));
vi.mock("@/lib/deployments/draft-resource", () => ({
  authorizeDraftResource: mocks.authorize,
  draftResourceError: () => Response.json({ error: "Comparison unavailable" }, { status: 503 }),
}));
vi.mock("@/lib/control-plane/active-contract", () => ({
  readPublishedDeploymentContract: mocks.published,
}));
vi.mock("@/lib/control-plane/drafts", () => ({ readDraftDeploymentContract: mocks.draft }));
vi.mock("@/lib/deployments/impact/replay-service", () => ({ replayDraftUsage: mocks.replay }));
import { POST } from "./route";
const auth = {
  userId: "reviewer",
  named: { latestReleaseIdentity: "release" },
  target: {
    project: { id: "project", currentRevision: "revision" },
    target: { project: "analytics", environment: "production" },
  },
};
const context = { params: Promise.resolve({ draftId: "draft" }) };
const request = (body: unknown = { publishedRevision: "revision", releaseIdentity: "release" }) =>
  new Request("https://cloud.example/api/drafts/draft/impact/replay", {
    method: "POST",
    body: JSON.stringify(body),
  });
beforeEach(() => {
  vi.clearAllMocks();
  mocks.authorize.mockResolvedValue(auth);
  mocks.published.mockResolvedValue({ activationRevision: "revision" });
  mocks.draft.mockResolvedValue({ projectId: "project", releaseIdentity: "release" });
  mocks.replay.mockResolvedValue({ results: [], selected: 0, stopped: false });
});
it("requires mutation authorization before loading or executing anything", async () => {
  mocks.authorize.mockResolvedValue({
    response: Response.json({ error: "Forbidden" }, { status: 403 }),
  });
  expect((await POST(request(), context)).status).toBe(403);
  expect(mocks.authorize).toHaveBeenCalledWith(expect.any(Request), "draft", true);
  expect(mocks.published).not.toHaveBeenCalled();
  expect(mocks.replay).not.toHaveBeenCalled();
});
it("refuses changed model identities before replay", async () => {
  expect(
    (await POST(request({ publishedRevision: "old", releaseIdentity: "release" }), context)).status,
  ).toBe(409);
  expect(mocks.replay).not.toHaveBeenCalled();
  mocks.draft.mockResolvedValue({ projectId: "foreign", releaseIdentity: "release" });
  expect((await POST(request(), context)).status).toBe(409);
  expect(mocks.replay).not.toHaveBeenCalled();
});
it("bounds and closes its request body and requires saved staging", async () => {
  expect(
    (
      await POST(
        request({
          publishedRevision: "revision",
          releaseIdentity: "release",
          principal: { roles: ["admin"] },
        }),
        context,
      )
    ).status,
  ).toBe(400);
  expect((await POST(request({ extra: "x".repeat(2000) }), context)).status).toBe(400);
  mocks.authorize.mockResolvedValue({ ...auth, named: { latestReleaseIdentity: null } });
  expect((await POST(request(), context)).status).toBe(409);
  expect(mocks.replay).not.toHaveBeenCalled();
});
it("runs verified snapshots and keeps replay errors separate from publishing", async () => {
  expect((await POST(request(), context)).status).toBe(200);
  expect(mocks.replay).toHaveBeenCalledWith(
    expect.objectContaining({
      projectId: "project",
      draftId: "draft",
      target: auth.target.target,
      // The member the route authenticated, never the request's cookie.
      member: { userId: "reviewer" },
    }),
  );
  mocks.replay.mockRejectedValue(new Error("secret"));
  const response = await POST(request(), context);
  expect(response.status).toBe(503);
  expect(await response.text()).not.toContain("secret");
});

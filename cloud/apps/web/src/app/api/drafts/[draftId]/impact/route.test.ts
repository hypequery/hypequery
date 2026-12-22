import { beforeEach, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ authorize: vi.fn(), read: vi.fn() }));
vi.mock("@/lib/deployments/draft-resource", () => ({
  authorizeDraftResource: mocks.authorize,
  draftResourceError: () => Response.json({ error: "Usage unavailable" }, { status: 503 }),
}));
vi.mock("@/lib/deployments/impact/draft-impact", () => ({ readDraftConsumerImpact: mocks.read }));
import { GET } from "./route";
const context = { params: Promise.resolve({ draftId: "draft" }) };
const auth = {
  userId: "user-1",
  named: { latestReleaseIdentity: "release" },
  target: {
    project: { id: "project", currentRevision: "revision" },
    target: { project: "project", environment: "production" },
  },
};
const request = () =>
  new Request(
    "https://cloud.example/api/drafts/draft/impact?releaseIdentity=release&publishedRevision=revision",
  );
beforeEach(() => {
  vi.clearAllMocks();
  mocks.authorize.mockResolvedValue(auth);
  mocks.read.mockResolvedValue({ releaseIdentity: "release", publishedRevision: "revision" });
});
it("requires scoped draft authorization before reading history", async () => {
  mocks.authorize.mockResolvedValue({ response: Response.json({}, { status: 403 }) });
  expect((await GET(request(), context)).status).toBe(403);
  expect(mocks.read).not.toHaveBeenCalled();
  expect(mocks.authorize).toHaveBeenCalledWith(expect.any(Request), "draft", false);
});
it("refuses mismatched review identities before and after the history read", async () => {
  mocks.authorize.mockResolvedValue({ ...auth, named: { latestReleaseIdentity: "new" } });
  expect((await GET(request(), context)).status).toBe(409);
  expect(mocks.read).not.toHaveBeenCalled();
  mocks.authorize.mockResolvedValue(auth);
  mocks.read.mockResolvedValue({ releaseIdentity: "release", publishedRevision: "moved" });
  expect((await GET(request(), context)).status).toBe(409);
});
it("returns only matching history and handles unavailable history separately", async () => {
  expect((await GET(request(), context)).status).toBe(200);
  expect(mocks.read).toHaveBeenCalledWith(
    "project",
    auth.target.target,
    auth.named,
    expect.any(Date),
    // The reviewer, so their own private dashboards are named.
    auth.userId,
  );
  mocks.read.mockRejectedValue(new Error("secret"));
  const response = await GET(request(), context);
  expect(response.status).toBe(503);
  expect(await response.text()).not.toContain("secret");
});
it("reads usage for a draft with no staged release against its working model", async () => {
  mocks.authorize.mockResolvedValue({ ...auth, named: { latestReleaseIdentity: null } });
  mocks.read.mockResolvedValue({ releaseIdentity: null, publishedRevision: "revision" });
  const unstaged = new Request(
    "https://cloud.example/api/drafts/draft/impact?releaseIdentity=&publishedRevision=revision",
  );
  expect((await GET(unstaged, context)).status).toBe(200);
});

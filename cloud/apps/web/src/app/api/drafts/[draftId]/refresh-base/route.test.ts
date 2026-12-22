import { beforeEach, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ authorize: vi.fn(), review: vi.fn(), refresh: vi.fn() }));
vi.mock("@/lib/deployments/draft-resource", () => ({
  authorizeDraftResource: mocks.authorize,
  draftResourceError: () => Response.json({ error: "Could not refresh." }, { status: 500 }),
}));
vi.mock("@/lib/deployments/draft-review", () => ({ readDraftReview: mocks.review }));
vi.mock("@/lib/deployments/code-draft-base", () => ({ refreshCodeDraftBase: mocks.refresh }));
import { POST } from "./route";
const input = {
  expectedBaseRevision: "a".repeat(64),
  expectedPublishedRevision: "b".repeat(64),
  expectedReleaseIdentity: "c".repeat(64),
};
const auth = {
  context: { organization: { id: "org" } },
  target: { project: { id: "project" } },
  named: { source: "code", archivedAt: null },
};
const call = (body: unknown = input) =>
  POST(
    new Request("https://cloud.test/api/drafts/draft/refresh-base", {
      method: "POST",
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({ draftId: "draft" }) },
  );
beforeEach(() => {
  vi.clearAllMocks();
  mocks.authorize.mockResolvedValue(auth);
  mocks.review.mockResolvedValue({
    source: "code",
    archived: false,
    baseRevision: input.expectedBaseRevision,
    expectedRevision: input.expectedPublishedRevision,
    releaseIdentity: input.expectedReleaseIdentity,
  });
  mocks.refresh.mockResolvedValue(true);
});
it("requires mutation authorization before reading any draft or updating its base", async () => {
  mocks.authorize.mockResolvedValue({
    response: Response.json({ error: "Forbidden" }, { status: 403 }),
  });
  expect((await call()).status).toBe(403);
  expect(mocks.authorize).toHaveBeenCalledWith(expect.any(Request), "draft", true);
  expect(mocks.review).not.toHaveBeenCalled();
  expect(mocks.refresh).not.toHaveBeenCalled();
});
it.each([
  { expectedBaseRevision: "d".repeat(64) },
  { expectedPublishedRevision: null },
  { expectedReleaseIdentity: "d".repeat(64) },
])("rejects changed review identities %j", async (change) => {
  expect((await call({ ...input, ...change })).status).toBe(409);
  expect(mocks.refresh).not.toHaveBeenCalled();
});
it.each([
  { source: "chat", archivedAt: null },
  { source: "code", archivedAt: new Date() },
])("refuses non-code or archived drafts", async (named) => {
  mocks.authorize.mockResolvedValue({ ...auth, named });
  expect((await call()).status).toBe(409);
  expect(mocks.refresh).not.toHaveBeenCalled();
});
it("rejects malformed or extra fields, including a client-supplied contract", async () => {
  expect((await call({ ...input, contract: {} })).status).toBe(400);
  expect((await call({ ...input, expectedReleaseIdentity: null })).status).toBe(400);
  expect(mocks.refresh).not.toHaveBeenCalled();
});
it("refuses unavailable verified snapshots and changes during the final update", async () => {
  mocks.review.mockResolvedValueOnce(undefined);
  expect((await call()).status).toBe(409);
  mocks.refresh.mockResolvedValue(false);
  expect((await call()).status).toBe(409);
});
it("refreshes only the exact reviewed saved upload under its authorized scope", async () => {
  const response = await call();
  expect(response.status).toBe(200);
  expect(mocks.refresh).toHaveBeenCalledWith({
    ...input,
    organizationId: "org",
    projectId: "project",
    draftId: "draft",
  });
  expect(await response.json()).toEqual({
    draft: {
      id: "draft",
      baseRevision: input.expectedPublishedRevision,
      latestReleaseIdentity: input.expectedReleaseIdentity,
    },
  });
});

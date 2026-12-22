import { beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ authorize: vi.fn(), find: vi.fn(), read: vi.fn() }));
vi.mock("@/lib/deployments/version-request", () => ({ authorizeVersionRequest: mocks.authorize }));
vi.mock("@/lib/deployments/version-service", () => ({ findProjectVersion: mocks.find }));
vi.mock("@/lib/deployments/impact/release-dashboard-impact", () => ({
  readReleaseDashboardBreakage: mocks.read,
}));
const { GET } = await import("./route");

const release = "a".repeat(64);
const auth = {
  userId: "user-1",
  target: { project: { id: "project" }, target: { project: "p", environment: "production" } },
};
const get = (query: string) =>
  GET(new Request(`https://cloud.test/api/deployments/dashboard-impact?${query}`));

beforeEach(() => {
  vi.clearAllMocks();
  mocks.authorize.mockResolvedValue(auth);
  mocks.read.mockResolvedValue({ dashboards: [], privateCount: 0, tileCount: 0 });
});

it("checks a release by identity as the reviewing member", async () => {
  const response = await get(`release=${release}`);
  expect(response.status).toBe(200);
  expect(mocks.read).toHaveBeenCalledWith({
    projectId: "project",
    target: auth.target.target,
    releaseIdentity: release,
    viewerUserId: "user-1",
  });
});

it("resolves a rollback's version label to its release", async () => {
  mocks.find.mockResolvedValue({ releaseIdentity: release });
  expect((await get("version=v3")).status).toBe(200);
  expect(mocks.find).toHaveBeenCalledWith(auth.target, "v3");
  expect(mocks.read).toHaveBeenCalledWith(expect.objectContaining({ releaseIdentity: release }));
});

it("refuses what it can't name, and hides failures' detail", async () => {
  expect((await get("release=nope")).status).toBe(404);
  mocks.find.mockResolvedValue(undefined);
  expect((await get("version=v9")).status).toBe(404);
  mocks.read.mockResolvedValue(undefined);
  expect((await get(`release=${release}`)).status).toBe(404);
  mocks.read.mockRejectedValue(new Error("secret"));
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  const failed = await get(`release=${release}`);
  expect(failed.status).toBe(503);
  expect(await failed.text()).not.toContain("secret");
});

it("passes the authorization refusal through", async () => {
  mocks.authorize.mockResolvedValue({ response: Response.json({}, { status: 403 }) });
  expect((await get(`release=${release}`)).status).toBe(403);
  expect(mocks.read).not.toHaveBeenCalled();
});

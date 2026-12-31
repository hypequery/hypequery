import { beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({
  context: vi.fn(),
  target: vi.fn(),
  version: vi.fn(),
  history: vi.fn(),
}));
vi.mock("@/db", () => ({ db: {} }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    throw new Error(`redirect:${url}`);
  },
  notFound: () => {
    throw new Error("not-found");
  },
}));
vi.mock("@/lib/organizations/request-context", () => ({ getOrganizationContext: mocks.context }));
vi.mock("@/lib/projects/provisioning", () => ({ getDefaultDeploymentTarget: mocks.target }));
vi.mock("@/lib/deployments/versions", async (original) => ({
  ...(await original<object>()),
  getPublishedVersion: mocks.version,
  listPublishedVersions: mocks.history,
}));
vi.mock("@/components/deployments/published-version-detail", () => ({
  PublishedVersionDetail: () => null,
}));
import Page from "./page";
const params = (version = "v1") => ({ params: Promise.resolve({ version }) });
beforeEach(() => {
  vi.clearAllMocks();
  mocks.context.mockResolvedValue({
    organization: { id: "org" },
    session: { user: { id: "user" } },
    membership: { role: "member" },
  });
  mocks.target.mockResolvedValue({ project: { id: "project" } });
  mocks.version.mockResolvedValue({ label: "v1" });
  mocks.history.mockResolvedValue({
    versions: [],
    currentVersion: "v2",
    currentRevision: "revision",
  });
});
describe("published version page", () => {
  it("resolves the requested version only within the signed-in organization's selected target", async () => {
    expect(await Page(params())).toBeTruthy();
    expect(mocks.target).toHaveBeenCalledWith("org", expect.any(Headers));
    expect(mocks.version).toHaveBeenCalledWith("project", 1);
    expect(mocks.history).toHaveBeenCalledWith("project", 20);
  });
  it("redirects signed-out visitors before reading history", async () => {
    mocks.context.mockResolvedValue(null);
    await expect(Page(params())).rejects.toThrow("redirect:/login");
    expect(mocks.version).not.toHaveBeenCalled();
  });
  it("refuses Analyst access before reading history", async () => {
    mocks.context.mockResolvedValue({
      organization: { id: "org" },
      membership: { role: "analyst" },
    });
    expect(await Page(params())).toBeTruthy();
    expect(mocks.target).not.toHaveBeenCalled();
    expect(mocks.version).not.toHaveBeenCalled();
  });
  it("returns not found for malformed labels and versions outside the selected target", async () => {
    await expect(Page(params("invalid"))).rejects.toThrow("not-found");
    expect(mocks.version).not.toHaveBeenCalled();
    mocks.version.mockResolvedValue(undefined);
    await expect(Page(params("v999"))).rejects.toThrow("not-found");
    expect(mocks.version).toHaveBeenCalledWith("project", 999);
  });
});

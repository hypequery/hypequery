import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  context: vi.fn(),
  target: vi.fn(),
  inputs: vi.fn(),
}));
vi.mock("@/lib/organizations/request-context", () => ({
  getOrganizationRequestContext: mocks.context,
}));
vi.mock("@/lib/projects/provisioning", () => ({ getDefaultDeploymentTarget: mocks.target }));
vi.mock("@/db", () => ({ db: {} }));
// The real derivation runs; only the database read is replaced.
vi.mock("@/lib/deployments/live-status", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/deployments/live-status")>()),
  readDeploymentLiveStatusInputs: mocks.inputs,
}));

import { GET } from "./route";

const request = () => new Request("https://cloud.hypequery.com/api/deployments/status");
const release = "a".repeat(64);
const project = { id: "project-id", currentRevision: "rev-1" };

beforeEach(() => {
  vi.clearAllMocks();
  mocks.context.mockResolvedValue({ organization: { id: "org" }, membership: { role: "member" } });
  mocks.target.mockResolvedValue({
    project,
    target: { project: "acme:analytics", environment: "production" },
  });
  mocks.inputs.mockResolvedValue({
    activeReleaseIdentity: release,
    latestOperation: {
      releaseIdentity: release,
      status: "activating",
      errorMessage: null,
      updatedAt: new Date(),
    },
    operations: { count: 2, updatedAt: new Date(), inProgressUpdatedAt: new Date() },
    releases: { count: 2, createdAt: new Date() },
    drafts: { count: 0, updatedAt: null },
  });
});

describe("deployment status", () => {
  it("returns the compact live status without caching", async () => {
    const response = await GET(request());
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const body = await response.json();
    expect(body).toMatchObject({
      revision: "rev-1",
      activeReleaseIdentity: release,
      latestOperation: { releaseIdentity: release, status: "activating" },
      inProgress: true,
    });
    expect(typeof body.token).toBe("string");
    expect(mocks.inputs).toHaveBeenCalledWith(project);
    expect(mocks.target).toHaveBeenCalledWith("org", expect.any(Headers));
  });

  it("requires a signed-in member who can view the workspace", async () => {
    mocks.context.mockResolvedValue(null);
    const signedOut = await GET(request());
    expect(signedOut.status).toBe(401);
    expect(signedOut.headers.get("cache-control")).toBe("no-store");

    mocks.context.mockResolvedValue({
      organization: { id: "org" },
      membership: { role: "analyst" },
    });
    const forbidden = await GET(request());
    expect(forbidden.status).toBe(403);
    expect(mocks.target).not.toHaveBeenCalled();
    expect(mocks.inputs).not.toHaveBeenCalled();
  });

  it("reports a missing project", async () => {
    mocks.target.mockResolvedValue(null);
    expect((await GET(request())).status).toBe(404);
    expect(mocks.inputs).not.toHaveBeenCalled();
  });
});

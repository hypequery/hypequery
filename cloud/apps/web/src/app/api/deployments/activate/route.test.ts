import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  activate: vi.fn(),
  getDefaultDeploymentTarget: vi.fn(),
  getOrganizationRequestContext: vi.fn(),
  isSameOriginRequest: vi.fn(),
  markDeploymentOperationLive: vi.fn(),
}));

vi.mock("@/lib/control-plane/postgres", () => ({
  postgresDeploymentActivationRegistry: { activate: mocks.activate },
}));
vi.mock("@/lib/control-plane/policy", () => ({
  canAccessDeploymentTarget: (role: string) => role === "owner" || role === "admin",
}));
vi.mock("@/lib/http/same-origin", () => ({
  isSameOriginRequest: mocks.isSameOriginRequest,
}));
vi.mock("@/lib/control-plane/deployment-operations", () => ({
  markDeploymentOperationLive: mocks.markDeploymentOperationLive,
}));
vi.mock("@/lib/organizations/request-context", () => ({
  getOrganizationRequestContext: mocks.getOrganizationRequestContext,
}));
vi.mock("@/lib/projects/provisioning", () => ({
  getDefaultDeploymentTarget: mocks.getDefaultDeploymentTarget,
}));

import { limitsAgainst } from "@/lib/dataset-access/limits-against";
import { POST } from "./route";

const releaseIdentity = "a".repeat(64);
const currentRevision = "b".repeat(64);
const target = {
  project: "acme:analytics",
  environment: "production",
};

function request(
  body: unknown = {
    releaseIdentity,
    expectedRevision: currentRevision,
  },
) {
  return new Request("https://cloud.hypequery.com/api/deployments/activate", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Origin: "https://cloud.hypequery.com",
    },
    body: JSON.stringify(body),
  });
}

describe("deployment activation route", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.isSameOriginRequest.mockReturnValue(true);
    mocks.getOrganizationRequestContext.mockResolvedValue({
      session: { user: { id: "user-id" } },
      organization: { id: "organization-id" },
      membership: { role: "owner" },
    });
    mocks.getDefaultDeploymentTarget.mockResolvedValue({
      project: { id: "project-id" },
      target,
    });
    mocks.activate.mockResolvedValue({
      status: "activated",
      activation: {
        kind: "hypequery-deployment-activation",
        version: 1,
        revision: "c".repeat(64),
        target,
        releaseIdentity,
        previousRevision: currentRevision,
        previousReleaseIdentity: "d".repeat(64),
        activatedAt: "2026-07-25T09:00:00.000Z",
      },
    });
    mocks.markDeploymentOperationLive.mockResolvedValue(undefined);
  });

  it("activates a release with optimistic revision matching", async () => {
    const response = await POST(request());

    expect(response.status).toBe(201);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(mocks.activate).toHaveBeenCalledWith({
      target,
      releaseIdentity,
      expectedRevision: currentRevision,
    });
    expect(mocks.markDeploymentOperationLive).toHaveBeenCalledWith(releaseIdentity);
    await expect(response.json()).resolves.toMatchObject({
      status: "activated",
      activation: { releaseIdentity },
    });
  });

  it("returns the current activation when another request wins the race", async () => {
    mocks.activate.mockResolvedValue({
      status: "conflict",
      reason: "revision-changed",
      current: {
        revision: "e".repeat(64),
        releaseIdentity: "f".repeat(64),
      },
    });

    const response = await POST(request());

    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toMatchObject({
      error: "The active deployment changed. Refresh and try again.",
      current: { revision: "e".repeat(64) },
    });
  });

  it("says when a release only lives on a draft instead of blaming a changed deployment", async () => {
    mocks.activate.mockResolvedValue({
      status: "conflict",
      reason: "draft-release",
      current: null,
    });

    const response = await POST(request());

    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toMatchObject({
      reason: "draft-release",
      error: expect.stringContaining("saved to a draft"),
    });
    expect(mocks.markDeploymentOperationLive).not.toHaveBeenCalled();
  });

  it("allows members to inspect deployments but not activate them", async () => {
    mocks.getOrganizationRequestContext.mockResolvedValue({
      session: { user: { id: "user-id" } },
      organization: { id: "organization-id" },
      membership: { role: "member" },
    });

    const response = await POST(request());

    expect(response.status).toBe(403);
    expect(mocks.getDefaultDeploymentTarget).not.toHaveBeenCalled();
    expect(mocks.activate).not.toHaveBeenCalled();
    expect(mocks.markDeploymentOperationLive).not.toHaveBeenCalled();
  });

  it("refuses a member some datasets are closed to, naming none", async () => {
    vi.mocked(limitsAgainst).mockResolvedValueOnce([
      { id: "l1", name: "payroll", tables: [], known: [] },
    ]);

    const response = await POST(request());

    expect(response.status).toBe(403);
    expect(await response.text()).toMatch(/^(?!.*payroll).*can't publish or roll back/);
    expect(limitsAgainst).toHaveBeenCalledWith("project-id", "user-id");
    expect(mocks.activate).not.toHaveBeenCalled();
  });

  it("rejects cross-origin mutations before reading the session", async () => {
    mocks.isSameOriginRequest.mockReturnValue(false);

    const response = await POST(request());

    expect(response.status).toBe(403);
    expect(mocks.getOrganizationRequestContext).not.toHaveBeenCalled();
    expect(mocks.activate).not.toHaveBeenCalled();
  });

  it("rejects malformed release identities", async () => {
    const response = await POST(
      request({
        releaseIdentity: "not-an-identity",
        expectedRevision: currentRevision,
      }),
    );

    expect(response.status).toBe(400);
    expect(mocks.activate).not.toHaveBeenCalled();
  });
});

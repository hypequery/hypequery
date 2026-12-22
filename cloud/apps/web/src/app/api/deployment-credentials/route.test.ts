import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getDefaultDeploymentTarget: vi.fn(),
  getOrganizationRequestContext: vi.fn(),
  listDeploymentCredentials: vi.fn(),
}));

vi.mock("@/lib/deployment-credentials/store", () => ({
  createDeploymentCredential: vi.fn(),
  listDeploymentCredentials: mocks.listDeploymentCredentials,
}));
vi.mock("@/lib/http/same-origin", () => ({
  isSameOriginRequest: vi.fn(),
}));
vi.mock("@/lib/organizations/request-context", () => ({
  getOrganizationRequestContext: mocks.getOrganizationRequestContext,
}));
vi.mock("@/lib/projects/provisioning", () => ({
  getDefaultDeploymentTarget: mocks.getDefaultDeploymentTarget,
}));

import { GET } from "./route";

describe("deployment credential management route", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("denies credential metadata to ordinary organisation members", async () => {
    mocks.getOrganizationRequestContext.mockResolvedValue({
      membership: { role: "member" },
      organization: { id: "organization-id" },
      session: { user: { id: "user-id" } },
    });
    mocks.getDefaultDeploymentTarget.mockResolvedValue({
      project: { id: "project-id" },
    });

    const response = await GET(
      new Request("https://cloud.hypequery.com/api/deployment-credentials"),
    );

    expect(response.status).toBe(403);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    await expect(response.json()).resolves.toEqual({
      error: "Ask an organisation owner or admin to manage deployment credentials.",
    });
    expect(mocks.listDeploymentCredentials).not.toHaveBeenCalled();
  });
});

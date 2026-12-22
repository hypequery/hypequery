import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getDefaultDeploymentTarget: vi.fn(),
  getOrganizationRequestContext: vi.fn(),
  wakeProjectConnection: vi.fn(),
}));

vi.mock("@/lib/organizations/request-context", () => ({
  getOrganizationRequestContext: mocks.getOrganizationRequestContext,
}));
vi.mock("@/lib/projects/provisioning", () => ({
  getDefaultDeploymentTarget: mocks.getDefaultDeploymentTarget,
}));
vi.mock("@/lib/project-connection/wake", () => ({
  wakeProjectConnection: mocks.wakeProjectConnection,
}));

import { GET } from "./route";

const target = {
  project: { id: "project-id", protocolName: "acme:analytics" },
  target: { project: "acme:analytics", environment: "production" },
};

function ping() {
  return GET(new Request("https://cloud.hypequery.com/api/clickhouse/connection/wake"));
}

describe("pinging the selected project's ClickHouse", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getOrganizationRequestContext.mockResolvedValue({
      organization: { id: "organization-id" },
      membership: { role: "member" },
    });
    mocks.getDefaultDeploymentTarget.mockResolvedValue(target);
  });

  it("returns the verdict for the selected project, never cached", async () => {
    mocks.wakeProjectConnection.mockResolvedValue({
      status: "unreachable",
      message: "Connection timed out.",
    });
    const response = await ping();
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(await response.json()).toEqual({
      projectId: "project-id",
      status: "unreachable",
      message: "Connection timed out.",
    });
    expect(mocks.wakeProjectConnection).toHaveBeenCalledWith(target);
  });

  it("needs a signed-in member who can view the workspace", async () => {
    mocks.getOrganizationRequestContext.mockResolvedValueOnce(null);
    expect((await ping()).status).toBe(401);

    mocks.getOrganizationRequestContext.mockResolvedValueOnce({
      organization: { id: "organization-id" },
      membership: { role: "nobody" },
    });
    expect((await ping()).status).toBe(403);
    expect(mocks.wakeProjectConnection).not.toHaveBeenCalled();
  });

  it("fails closed without leaking the error", async () => {
    mocks.wakeProjectConnection.mockRejectedValue(new Error("postgres://secret@db"));
    const response = await ping();
    expect(response.status).toBe(500);
    expect(JSON.stringify(await response.json())).not.toContain("secret");
  });
});

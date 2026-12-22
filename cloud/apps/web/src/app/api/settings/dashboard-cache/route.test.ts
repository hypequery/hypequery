import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  save: vi.fn(),
  recordAuditEvent: vi.fn(),
  getDefaultDeploymentTarget: vi.fn(),
  getOrganizationRequestContext: vi.fn(),
}));
vi.mock("@/lib/projects/dashboard-cache", () => ({
  MAX_DASHBOARD_CACHE_SECONDS: 86_400,
  saveDashboardCacheSeconds: mocks.save,
}));
vi.mock("@/lib/audit/store", () => ({ recordAuditEvent: mocks.recordAuditEvent }));
vi.mock("@/lib/http/same-origin", () => ({ isSameOriginRequest: () => true }));
vi.mock("@/lib/organizations/request-context", () => ({
  getOrganizationRequestContext: mocks.getOrganizationRequestContext,
}));
vi.mock("@/lib/projects/provisioning", () => ({
  getDefaultDeploymentTarget: mocks.getDefaultDeploymentTarget,
}));

import { PUT } from "./route";

const put = (body: unknown) =>
  PUT(
    new Request("https://cloud.hypequery.com/api/settings/dashboard-cache", {
      method: "PUT",
      body: JSON.stringify(body),
    }),
  );
const as = (role: string) =>
  mocks.getOrganizationRequestContext.mockResolvedValue({
    organization: { id: "org" },
    membership: { role },
    session: { user: { id: "user" } },
  });

describe("Settings › Dashboards cache", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    as("owner");
    mocks.getDefaultDeploymentTarget.mockResolvedValue({ project: { id: "project", slug: "p" } });
  });

  it("saves the project's setting and audits it", async () => {
    const response = await put({ seconds: 300 });
    expect(response.status).toBe(200);
    expect(mocks.save).toHaveBeenCalledWith("project", 300);
    expect(mocks.recordAuditEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "dashboards.cache_changed",
        metadata: { seconds: 300 },
      }),
    );
  });

  it("clears it back to the default", async () => {
    expect((await put({ seconds: null })).status).toBe(200);
    expect(mocks.save).toHaveBeenCalledWith("project", null);
  });

  it.each([{ seconds: -1 }, { seconds: 1.5 }, { seconds: 86_401 }, { seconds: "60" }, {}])(
    "refuses %j",
    async (body) => {
      expect((await put(body)).status).toBe(400);
      expect(mocks.save).not.toHaveBeenCalled();
    },
  );

  it("is for roles that can publish", async () => {
    as("analyst");
    expect((await put({ seconds: 60 })).status).toBe(403);
    expect(mocks.save).not.toHaveBeenCalled();
  });
});

import { beforeEach, describe, expect, it, vi } from "vitest";

import { BETA_SHARED_GATEWAY_LIMITS } from "@/lib/config/shared-gateway-limits";

const mocks = vi.hoisted(() => ({
  readTenantLimits: vi.fn(),
  saveTenantLimits: vi.fn(),
  organizationSharedGatewayLimits: vi.fn(),
  getDefaultDeploymentTarget: vi.fn(),
  getOrganizationRequestContext: vi.fn(),
  isSameOriginRequest: vi.fn(),
}));

vi.mock("@/lib/embed-settings/tenant-limits", () => ({
  readTenantLimits: mocks.readTenantLimits,
  saveTenantLimits: mocks.saveTenantLimits,
}));
vi.mock("@/lib/limits/shared-limiter", () => ({
  organizationSharedGatewayLimits: mocks.organizationSharedGatewayLimits,
}));
vi.mock("@/lib/http/same-origin", () => ({ isSameOriginRequest: mocks.isSameOriginRequest }));
vi.mock("@/lib/organizations/request-context", () => ({
  getOrganizationRequestContext: mocks.getOrganizationRequestContext,
}));
vi.mock("@/lib/projects/provisioning", () => ({
  getDefaultDeploymentTarget: mocks.getDefaultDeploymentTarget,
}));

import { DEFAULT_TENANT_TOKENS_PER_MONTH } from "@/lib/embed-chat/limits";
import { GET, PUT } from "./route";

const URL = "https://cloud.hypequery.com/api/embed/tenant-limits";
const put = (body: unknown) => PUT(new Request(URL, { method: "PUT", body: JSON.stringify(body) }));
const as = (role: string) => ({
  membership: { role },
  organization: { id: "org-1" },
  session: { user: { id: "user-1" } },
});
const defaults = {
  requestsPerMinute: BETA_SHARED_GATEWAY_LIMITS.tenant.requestsPerMinute,
  dailyExecutions: BETA_SHARED_GATEWAY_LIMITS.tenant.dailyExecutions,
  chatTokensPerMonth: DEFAULT_TENANT_TOKENS_PER_MONTH,
};

describe("per-customer limits route", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getOrganizationRequestContext.mockResolvedValue(as("admin"));
    mocks.getDefaultDeploymentTarget.mockResolvedValue({ project: { id: "proj-1" } });
    mocks.isSameOriginRequest.mockReturnValue(true);
    mocks.organizationSharedGatewayLimits.mockResolvedValue(BETA_SHARED_GATEWAY_LIMITS);
    mocks.readTenantLimits.mockResolvedValue({
      requestsPerMinute: null,
      dailyExecutions: null,
      chatTokensPerMonth: null,
    });
    mocks.saveTenantLimits.mockImplementation(async (_projectId, limits) => limits);
  });

  it("shows the project's settings with the organisation's defaults", async () => {
    mocks.getOrganizationRequestContext.mockResolvedValue(as("member"));
    const response = await GET(new Request(URL));
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      limits: { requestsPerMinute: null, dailyExecutions: null, chatTokensPerMonth: null },
      defaults,
    });
    expect(mocks.readTenantLimits).toHaveBeenCalledWith("proj-1");
    expect(mocks.organizationSharedGatewayLimits).toHaveBeenCalledWith("org-1");
  });

  it("saves all three values for an Admin, as that Admin", async () => {
    const response = await put({
      requestsPerMinute: 60,
      dailyExecutions: null,
      chatTokensPerMonth: 2_000_000,
    });
    expect(response.status).toBe(200);
    expect(mocks.saveTenantLimits).toHaveBeenCalledWith(
      "proj-1",
      { requestsPerMinute: 60, dailyExecutions: null, chatTokensPerMonth: 2_000_000 },
      "user-1",
    );
    await expect(response.json()).resolves.toEqual({
      limits: { requestsPerMinute: 60, dailyExecutions: null, chatTokensPerMonth: 2_000_000 },
      defaults,
    });
  });

  it("refuses a Developer, who can only view", async () => {
    mocks.getOrganizationRequestContext.mockResolvedValue(as("member"));
    expect(
      (await put({ requestsPerMinute: 60, dailyExecutions: 100, chatTokensPerMonth: null })).status,
    ).toBe(403);
    expect(mocks.saveTenantLimits).not.toHaveBeenCalled();
  });

  it("refuses a cross-origin change", async () => {
    mocks.isSameOriginRequest.mockReturnValue(false);
    expect(
      (await put({ requestsPerMinute: 60, dailyExecutions: 100, chatTokensPerMonth: null })).status,
    ).toBe(403);
    expect(mocks.saveTenantLimits).not.toHaveBeenCalled();
  });

  it("refuses values that aren't whole numbers in range", async () => {
    for (const body of [
      { requestsPerMinute: 0, dailyExecutions: null, chatTokensPerMonth: null },
      { requestsPerMinute: 1.5, dailyExecutions: null, chatTokensPerMonth: null },
      { requestsPerMinute: null, dailyExecutions: 1_000_001, chatTokensPerMonth: null },
      { requestsPerMinute: "60", dailyExecutions: null, chatTokensPerMonth: null },
      { requestsPerMinute: null, dailyExecutions: null },
      { requestsPerMinute: null, dailyExecutions: null, chatTokensPerMonth: 0 },
      { requestsPerMinute: null, dailyExecutions: null, chatTokensPerMonth: 1_000_000_001 },
      { requestsPerMinute: null, dailyExecutions: null, burst: 5 },
    ]) {
      expect((await put(body)).status).toBe(400);
    }
    expect(mocks.saveTenantLimits).not.toHaveBeenCalled();
  });
});

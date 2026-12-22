import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  listTenantMcpGrants: vi.fn(),
  revokeTenantMcpGrant: vi.fn(),
  revokeTenantMcpGrantsForTenant: vi.fn(),
  getDefaultDeploymentTarget: vi.fn(),
  getOrganizationRequestContext: vi.fn(),
  isSameOriginRequest: vi.fn(),
}));

vi.mock("@/lib/tenant-mcp/grant-store", () => ({
  listTenantMcpGrants: mocks.listTenantMcpGrants,
  revokeTenantMcpGrant: mocks.revokeTenantMcpGrant,
  revokeTenantMcpGrantsForTenant: mocks.revokeTenantMcpGrantsForTenant,
}));
vi.mock("@/lib/http/same-origin", () => ({ isSameOriginRequest: mocks.isSameOriginRequest }));
vi.mock("@/lib/organizations/request-context", () => ({
  getOrganizationRequestContext: mocks.getOrganizationRequestContext,
}));
vi.mock("@/lib/projects/provisioning", () => ({
  getDefaultDeploymentTarget: mocks.getDefaultDeploymentTarget,
}));

import { DELETE as revokeOne } from "./[grantId]/route";
import { DELETE as revokeTenant, GET } from "./route";

const URL = "https://cloud.hypequery.com/api/embed/mcp-grants";
const ID = "7d0c2c1e-3b8a-4f6e-9a51-2c4d6e8f0a1b";
const as = (role: string) => ({
  membership: { role },
  organization: { id: "org-1" },
  session: { user: { id: "user-1" } },
});
const params = (grantId: string) => ({ params: Promise.resolve({ grantId }) });

describe("tenant MCP grant routes", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getOrganizationRequestContext.mockResolvedValue(as("admin"));
    mocks.getDefaultDeploymentTarget.mockResolvedValue({ project: { id: "proj-1" } });
    mocks.isSameOriginRequest.mockReturnValue(true);
    mocks.listTenantMcpGrants.mockResolvedValue([{ id: ID, tenantKey: "northwind" }]);
    mocks.revokeTenantMcpGrant.mockResolvedValue(true);
    mocks.revokeTenantMcpGrantsForTenant.mockResolvedValue(2);
  });

  it("lists the session project's grants for those who manage embedding", async () => {
    const response = await GET(new Request(URL));
    expect(await response.json()).toEqual({ grants: [{ id: ID, tenantKey: "northwind" }] });
    expect(mocks.listTenantMcpGrants).toHaveBeenCalledWith("proj-1");
    // Developers see tenants, not who of theirs is connected.
    mocks.getOrganizationRequestContext.mockResolvedValue(as("member"));
    expect((await GET(new Request(URL))).status).toBe(403);
  });

  it("revokes one, as the signed-in member, in the session's project", async () => {
    const response = await revokeOne(new Request(`${URL}/${ID}`, { method: "DELETE" }), params(ID));
    expect(response.status).toBe(200);
    expect(mocks.revokeTenantMcpGrant).toHaveBeenCalledWith("proj-1", ID, {
      type: "user",
      userId: "user-1",
    });
    mocks.revokeTenantMcpGrant.mockResolvedValue(false);
    expect(
      (await revokeOne(new Request(`${URL}/${ID}`, { method: "DELETE" }), params(ID))).status,
    ).toBe(404);
    expect(
      (await revokeOne(new Request(`${URL}/x`, { method: "DELETE" }), params("not-a-uuid"))).status,
    ).toBe(404);
  });

  it("revokes all of a tenant's", async () => {
    const response = await revokeTenant(
      new Request(`${URL}?tenantKey=northwind`, { method: "DELETE" }),
    );
    expect(await response.json()).toEqual({ revoked: 2 });
    expect(mocks.revokeTenantMcpGrantsForTenant).toHaveBeenCalledWith("proj-1", "northwind", {
      type: "user",
      userId: "user-1",
    });
    expect((await revokeTenant(new Request(URL, { method: "DELETE" }))).status).toBe(400);
  });

  it("refuses cross-site and under-privileged revocation", async () => {
    mocks.isSameOriginRequest.mockReturnValue(false);
    expect(
      (await revokeOne(new Request(`${URL}/${ID}`, { method: "DELETE" }), params(ID))).status,
    ).toBe(403);
    mocks.isSameOriginRequest.mockReturnValue(true);
    mocks.getOrganizationRequestContext.mockResolvedValue(as("member"));
    expect(
      (await revokeTenant(new Request(`${URL}?tenantKey=northwind`, { method: "DELETE" }))).status,
    ).toBe(403);
    expect(mocks.revokeTenantMcpGrant).not.toHaveBeenCalled();
    expect(mocks.revokeTenantMcpGrantsForTenant).not.toHaveBeenCalled();
  });
});

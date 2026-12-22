import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  createEmbedTenant: vi.fn(),
  listEmbedTenants: vi.fn(),
  updateEmbedTenant: vi.fn(),
  deleteEmbedTenant: vi.fn(),
  deleteEmbedTenantEndUserData: vi.fn(),
  readEmbedTenantKey: vi.fn(),
  readEmbedTenant: vi.fn(),
  revokeTenantMcpGrantsForTenant: vi.fn(),
  getDefaultDeploymentTarget: vi.fn(),
  getOrganizationRequestContext: vi.fn(),
  isSameOriginRequest: vi.fn(),
}));

vi.mock("@/lib/embed-access/store", () => ({
  EmbedAccessConflictError: class extends Error {},
  createEmbedTenant: mocks.createEmbedTenant,
  listEmbedTenants: mocks.listEmbedTenants,
  updateEmbedTenant: mocks.updateEmbedTenant,
  deleteEmbedTenant: mocks.deleteEmbedTenant,
  deleteEmbedTenantEndUserData: mocks.deleteEmbedTenantEndUserData,
  readEmbedTenantKey: mocks.readEmbedTenantKey,
  readEmbedTenant: mocks.readEmbedTenant,
}));
vi.mock("@/lib/tenant-mcp/grant-store", () => ({
  revokeTenantMcpGrantsForTenant: mocks.revokeTenantMcpGrantsForTenant,
}));
vi.mock("@/lib/http/same-origin", () => ({ isSameOriginRequest: mocks.isSameOriginRequest }));
vi.mock("@/lib/organizations/request-context", () => ({
  getOrganizationRequestContext: mocks.getOrganizationRequestContext,
}));
vi.mock("@/lib/projects/provisioning", () => ({
  getDefaultDeploymentTarget: mocks.getDefaultDeploymentTarget,
}));

import { GET, POST } from "./route";
import { DELETE, GET as GET_ONE, PATCH } from "./[tenantId]/route";

const URL = "https://cloud.hypequery.com/api/embed/tenants";
const ID = "7d0c2c1e-3b8a-4f6e-9a51-2c4d6e8f0a1b";
const as = (role: string) => ({
  membership: { role },
  organization: { id: "org-1" },
  session: { user: { id: "user-1" } },
});
const item = (id = ID) => ({ params: Promise.resolve({ tenantId: id }) });

describe("embed tenants routes", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getOrganizationRequestContext.mockResolvedValue(as("admin"));
    mocks.getDefaultDeploymentTarget.mockResolvedValue({ project: { id: "proj-1" } });
    mocks.isSameOriginRequest.mockReturnValue(true);
    mocks.listEmbedTenants.mockResolvedValue([]);
    mocks.createEmbedTenant.mockImplementation(async (_env, input) => ({ id: ID, ...input }));
    mocks.updateEmbedTenant.mockResolvedValue({ id: ID, tenantKey: "northwind", enabled: true });
    mocks.deleteEmbedTenant.mockResolvedValue(true);
    mocks.readEmbedTenantKey.mockResolvedValue("northwind");
    mocks.revokeTenantMcpGrantsForTenant.mockResolvedValue(0);
  });

  it("lets Developers list but not change tenants", async () => {
    mocks.getOrganizationRequestContext.mockResolvedValue(as("member"));
    expect((await GET(new Request(URL))).status).toBe(200);
    expect(
      (
        await POST(
          new Request(URL, {
            method: "POST",
            body: JSON.stringify({ tenantKey: "a", displayName: "A" }),
          }),
        )
      ).status,
    ).toBe(403);
    expect((await PATCH(new Request(URL, { method: "PATCH", body: "{}" }), item())).status).toBe(
      403,
    );
    expect((await DELETE(new Request(URL, { method: "DELETE" }), item())).status).toBe(403);
    expect(mocks.updateEmbedTenant).not.toHaveBeenCalled();
    expect(mocks.deleteEmbedTenant).not.toHaveBeenCalled();
  });

  it("scopes changes to the session's project", async () => {
    await PATCH(
      new Request(URL, { method: "PATCH", body: JSON.stringify({ enabled: false }) }),
      item(),
    );
    expect(mocks.updateEmbedTenant).toHaveBeenCalledWith("proj-1", ID, { enabled: false });
    await DELETE(new Request(URL, { method: "DELETE" }), item());
    expect(mocks.deleteEmbedTenant).toHaveBeenCalledWith("proj-1", ID);
  });

  it("ends a tenant's MCP sign-ins when it is disabled or removed", async () => {
    await PATCH(
      new Request(URL, { method: "PATCH", body: JSON.stringify({ displayName: "Northwind" }) }),
      item(),
    );
    expect(mocks.revokeTenantMcpGrantsForTenant).not.toHaveBeenCalled();
    mocks.updateEmbedTenant.mockResolvedValue({ id: ID, tenantKey: "northwind", enabled: false });
    await PATCH(
      new Request(URL, { method: "PATCH", body: JSON.stringify({ enabled: false }) }),
      item(),
    );
    expect(mocks.revokeTenantMcpGrantsForTenant).toHaveBeenLastCalledWith(
      "proj-1",
      "northwind",
      { type: "user", userId: "user-1" },
      "tenant-disabled",
    );
    mocks.revokeTenantMcpGrantsForTenant.mockClear();
    expect((await DELETE(new Request(URL, { method: "DELETE" }), item())).status).toBe(200);
    expect(mocks.revokeTenantMcpGrantsForTenant).toHaveBeenCalledWith(
      "proj-1",
      "northwind",
      { type: "user", userId: "user-1" },
      "tenant-disabled",
    );
    // Removal also deletes the tenant's end-user threads and analyses.
    expect(mocks.deleteEmbedTenantEndUserData).toHaveBeenCalledWith("proj-1", "northwind");
  });

  it("answers 404 for a malformed or foreign id", async () => {
    expect((await DELETE(new Request(URL, { method: "DELETE" }), item("not-a-uuid"))).status).toBe(
      404,
    );
    mocks.updateEmbedTenant.mockResolvedValue(null);
    expect(
      (
        await PATCH(
          new Request(URL, { method: "PATCH", body: JSON.stringify({ enabled: true }) }),
          item(),
        )
      ).status,
    ).toBe(404);
  });

  it("refuses an empty patch and a malformed key", async () => {
    expect((await PATCH(new Request(URL, { method: "PATCH", body: "{}" }), item())).status).toBe(
      400,
    );
    expect(
      (
        await POST(
          new Request(URL, {
            method: "POST",
            body: JSON.stringify({ tenantKey: "a/b", displayName: "A" }),
          }),
        )
      ).status,
    ).toBe(400);
  });

  it("reads one customer of the session's project for its page, to anyone who can view", async () => {
    mocks.getOrganizationRequestContext.mockResolvedValue(as("member"));
    mocks.readEmbedTenant.mockResolvedValue({ id: ID, tenantKey: "acme", displayName: "Acme" });
    const response = await GET_ONE(new Request(`${URL}/${ID}`), item());
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      tenant: { id: ID, tenantKey: "acme", displayName: "Acme" },
    });
    expect(mocks.readEmbedTenant).toHaveBeenCalledWith("proj-1", ID);

    mocks.readEmbedTenant.mockResolvedValue(null);
    expect((await GET_ONE(new Request(`${URL}/${ID}`), item())).status).toBe(404);
    expect((await GET_ONE(new Request(`${URL}/x`), item("x"))).status).toBe(404);
    expect(mocks.readEmbedTenant).toHaveBeenCalledTimes(2);
  });
});

import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  syncEmbedTenants: vi.fn(),
  deleteEmbedTenant: vi.fn(),
  deleteEmbedTenantEndUserData: vi.fn(),
  updateEmbedTenant: vi.fn(),
  revokeTenantMcpGrantsForTenant: vi.fn(async () => 1),
  tenantKeysWithLiveTenantMcpGrants: vi.fn(),
}));

vi.mock("../embed-access/store", () => ({
  syncEmbedTenants: mocks.syncEmbedTenants,
  deleteEmbedTenant: mocks.deleteEmbedTenant,
  deleteEmbedTenantEndUserData: mocks.deleteEmbedTenantEndUserData,
  updateEmbedTenant: mocks.updateEmbedTenant,
}));
vi.mock("@/lib/tenant-mcp/grant-store", () => ({
  revokeTenantMcpGrantsForTenant: mocks.revokeTenantMcpGrantsForTenant,
  tenantKeysWithLiveTenantMcpGrants: mocks.tenantKeysWithLiveTenantMcpGrants,
}));

import { apiKeyActor } from "@/lib/audit/events";
import { removeTenant, syncTenants } from "./tenant-service";

const actor = apiKeyActor("cred-1");

describe("tenant sync", () => {
  beforeEach(() => vi.clearAllMocks());

  it("ends the MCP sign-ins of every tenant the sync leaves disabled", async () => {
    mocks.syncEmbedTenants.mockResolvedValue({
      created: 0,
      updated: 3,
      disabled: ["contoso", "fabrikam"],
    });
    mocks.tenantKeysWithLiveTenantMcpGrants.mockResolvedValue(["contoso"]);

    await expect(
      syncTenants("proj-1", [{ id: "contoso", name: "Contoso", enabled: false }], actor),
    ).resolves.toEqual({ created: 0, updated: 3 });

    expect(mocks.tenantKeysWithLiveTenantMcpGrants).toHaveBeenCalledWith("proj-1", [
      "contoso",
      "fabrikam",
    ]);
    expect(mocks.revokeTenantMcpGrantsForTenant).toHaveBeenCalledOnce();
    expect(mocks.revokeTenantMcpGrantsForTenant).toHaveBeenCalledWith(
      "proj-1",
      "contoso",
      actor,
      "tenant-disabled",
    );
  });

  it("revokes nothing when no tenant ends up disabled", async () => {
    mocks.syncEmbedTenants.mockResolvedValue({ created: 1, updated: 0, disabled: [] });
    mocks.tenantKeysWithLiveTenantMcpGrants.mockResolvedValue([]);

    await syncTenants("proj-1", [{ id: "northwind", name: "Northwind" }], actor);

    expect(mocks.revokeTenantMcpGrantsForTenant).not.toHaveBeenCalled();
  });
});

describe("removeTenant", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.revokeTenantMcpGrantsForTenant.mockResolvedValue(1);
    mocks.updateEmbedTenant.mockResolvedValue({ tenantKey: "northwind", enabled: false });
    mocks.deleteEmbedTenant.mockResolvedValue(true);
  });

  it("disables first, cleans up, then tombstones the tenant", async () => {
    expect(await removeTenant("project-1", "tenant-1", "user-1")).toBe(true);
    expect(mocks.updateEmbedTenant).toHaveBeenCalledWith("project-1", "tenant-1", {
      enabled: false,
    });
    expect(mocks.revokeTenantMcpGrantsForTenant).toHaveBeenCalledWith(
      "project-1",
      "northwind",
      expect.anything(),
      "tenant-disabled",
    );
    expect(mocks.deleteEmbedTenantEndUserData).toHaveBeenCalledWith("project-1", "northwind");
    expect(mocks.updateEmbedTenant.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.revokeTenantMcpGrantsForTenant.mock.invocationCallOrder[0]!,
    );
    expect(mocks.deleteEmbedTenantEndUserData.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.deleteEmbedTenant.mock.invocationCallOrder[0]!,
    );
  });

  it("deletes nothing when there was no such tenant", async () => {
    mocks.updateEmbedTenant.mockResolvedValue(null);
    expect(await removeTenant("project-1", "tenant-1", "user-1")).toBe(false);
    expect(mocks.deleteEmbedTenantEndUserData).not.toHaveBeenCalled();
    expect(mocks.revokeTenantMcpGrantsForTenant).not.toHaveBeenCalled();
    expect(mocks.deleteEmbedTenant).not.toHaveBeenCalled();
  });

  it("leaves a failed cleanup disabled but not tombstoned, so removal can be retried", async () => {
    mocks.deleteEmbedTenantEndUserData.mockRejectedValueOnce(new Error("database unavailable"));
    await expect(removeTenant("project-1", "tenant-1", "user-1")).rejects.toThrow(
      "database unavailable",
    );
    expect(mocks.updateEmbedTenant).toHaveBeenCalledWith("project-1", "tenant-1", {
      enabled: false,
    });
    expect(mocks.deleteEmbedTenant).not.toHaveBeenCalled();
  });
});

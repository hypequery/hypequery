import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
  class EmbedAccessConflictError extends Error {}
  return {
    EmbedAccessConflictError,
    createEmbedTenant: vi.fn(),
    updateEmbedPermissionSet: vi.fn(),
    readEmbedPermissionSet: vi.fn(),
    updateTenant: vi.fn(),
    listTenantMcpGrants: vi.fn(),
  };
});

vi.mock("@/lib/billing/organization-entitlements", () => ({ organizationHasEntitlement: vi.fn() }));
vi.mock("@/lib/embed-access/store", () => ({
  EmbedAccessConflictError: mocks.EmbedAccessConflictError,
  createEmbedTenant: mocks.createEmbedTenant,
  updateEmbedPermissionSet: mocks.updateEmbedPermissionSet,
  readEmbedPermissionSet: mocks.readEmbedPermissionSet,
}));
vi.mock("@/lib/customer-access/tenant-service", () => ({ updateTenant: mocks.updateTenant }));
vi.mock("@/lib/tenant-mcp/grant-store", () => ({ listTenantMcpGrants: mocks.listTenantMcpGrants }));
vi.mock("@/lib/projects/project-target", () => ({
  resolveProjectTarget: async () => ({
    status: "found",
    target: { project: { id: "project-id" } },
  }),
}));

import { permissionSetsUpdate, tenantGrantsList, tenantsCreate, tenantsUpdate } from "./customers";
import type { OperationDefinition } from "./define";
import { OperationError } from "./errors";
import { runOperation } from "./run";

const run = (operation: unknown, raw: Record<string, unknown>, role = "admin") =>
  runOperation(
    operation as OperationDefinition,
    { userId: "user-id", organizationId: "org", organizationSlug: "acme", role, via: "bearer" },
    raw,
    { requestId: "req_test", origin: "https://cloud.hypequery.com" },
  );
async function code(promise: Promise<unknown>) {
  try {
    await promise;
    return null;
  } catch (error) {
    if (error instanceof OperationError) return { code: error.code, issues: error.issues };
    throw error;
  }
}

describe("customer access operations", () => {
  beforeEach(() => vi.clearAllMocks());

  it("registers a customer through the page's schema", async () => {
    mocks.createEmbedTenant.mockResolvedValue({ id: "t1", tenantKey: "northwind" });

    await expect(
      run(tenantsCreate, {
        project: "analytics",
        tenantKey: "northwind",
        displayName: "Northwind",
      }),
    ).resolves.toEqual({ tenant: { id: "t1", tenantKey: "northwind" } });
    expect(mocks.createEmbedTenant).toHaveBeenCalledWith("project-id", {
      tenantKey: "northwind",
      displayName: "Northwind",
      enabled: true,
    });
  });

  it("names a duplicate customer and invalid fields", async () => {
    mocks.createEmbedTenant.mockRejectedValue(new mocks.EmbedAccessConflictError());
    expect(
      (
        await code(
          run(tenantsCreate, { project: "analytics", tenantKey: "northwind", displayName: "N" }),
        )
      )?.code,
    ).toBe("TENANT_EXISTS");

    expect(
      await code(
        run(tenantsCreate, { project: "analytics", tenantKey: "northwind", displayName: " " }),
      ),
    ).toMatchObject({ code: "INVALID_INPUT", issues: [{ path: "displayName" }] });
  });

  it("disables a customer through the shared service, which ends its MCP sign-ins", async () => {
    mocks.updateTenant.mockResolvedValue({ id: "t1", enabled: false });
    const tenant = "00000000-0000-4000-8000-000000000001";

    expect(
      (await code(run(tenantsUpdate, { project: "analytics", tenant, enabled: false })))?.code,
    ).toBe("CONFIRMATION_REQUIRED");
    expect(mocks.updateTenant).not.toHaveBeenCalled();

    await run(tenantsUpdate, { project: "analytics", tenant, enabled: false, confirm: true });
    expect(mocks.updateTenant).toHaveBeenCalledWith(
      "project-id",
      tenant,
      { enabled: false },
      "user-id",
    );
  });

  it("keeps the saved values of fields a permission set edit leaves out", async () => {
    mocks.readEmbedPermissionSet.mockResolvedValue({
      label: "Customers",
      datasets: "*",
      starterPrompts: ["Revenue this month?"],
      allowExport: true,
      showQuery: false,
      modelTier: "premium",
      limits: { messagesPerUserPerDay: 5, messagesPerTenantPerDay: 20 },
      revision: 3,
    });
    mocks.updateEmbedPermissionSet.mockResolvedValue({ id: "p" });

    await run(permissionSetsUpdate, {
      project: "analytics",
      permissionSet: "00000000-0000-4000-8000-000000000002",
      expectedRevision: 3,
      label: "Key customers",
    });
    expect(mocks.updateEmbedPermissionSet).toHaveBeenCalledWith(
      "project-id",
      "00000000-0000-4000-8000-000000000002",
      {
        expectedRevision: 3,
        label: "Key customers",
        datasets: "*",
        starterPrompts: ["Revenue this month?"],
        allowExport: true,
        showQuery: false,
        modelTier: "premium",
        limits: { messagesPerUserPerDay: 5, messagesPerTenantPerDay: 20 },
      },
    );
  });

  it("refuses a stale permission set edit", async () => {
    mocks.updateEmbedPermissionSet.mockResolvedValue("stale");
    mocks.readEmbedPermissionSet.mockResolvedValue({ label: "Customers", datasets: "*" });
    expect(
      (
        await code(
          run(permissionSetsUpdate, {
            project: "analytics",
            permissionSet: "00000000-0000-4000-8000-000000000002",
            expectedRevision: 3,
            label: "Customers",
            datasets: "*",
          }),
        )
      )?.code,
    ).toBe("STALE_REVISION");
  });

  it("keeps changes and the list of customers' users to Admins", async () => {
    expect(
      (
        await code(
          run(tenantsCreate, { project: "analytics", tenantKey: "n", displayName: "N" }, "member"),
        )
      )?.code,
    ).toBe("FORBIDDEN");
    expect((await code(run(tenantGrantsList, { project: "analytics" }, "member")))?.code).toBe(
      "FORBIDDEN",
    );
  });
});

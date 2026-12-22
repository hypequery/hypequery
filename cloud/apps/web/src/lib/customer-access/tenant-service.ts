import { userActor, type AuditActor } from "@/lib/audit/events";
import {
  revokeTenantMcpGrantsForTenant,
  tenantKeysWithLiveTenantMcpGrants,
} from "@/lib/tenant-mcp/grant-store";
import type { z } from "zod";
import type { embedTenantPatchSchema } from "../embed-access/schemas";
import {
  deleteEmbedTenant,
  deleteEmbedTenantEndUserData,
  syncEmbedTenants,
  updateEmbedTenant,
} from "../embed-access/store";

/**
 * Every change that disables or removes a tenant goes through here, because
 * disabling ends the tenant's MCP sign-ins for good; enabling it
 * again doesn't bring them back.
 */

/** Changes a tenant for the Customer access page and the operation registry. */
export async function updateTenant(
  projectId: string,
  tenantId: string,
  patch: z.output<typeof embedTenantPatchSchema>,
  userId: string,
) {
  const tenant = await updateEmbedTenant(projectId, tenantId, patch);
  if (tenant && !tenant.enabled) {
    await revokeTenantMcpGrantsForTenant(
      projectId,
      tenant.tenantKey,
      userActor(userId),
      "tenant-disabled",
    );
  }
  return tenant;
}

/**
 * Removes a tenant, ends its MCP sign-ins and deletes its end users' threads
 * and analyses. False when there was no such tenant.
 */
export async function removeTenant(
  projectId: string,
  tenantId: string,
  userId: string,
): Promise<boolean> {
  // Disable first, so no new end-user request is admitted while cleanup runs.
  // Keep the live row until every idempotent cleanup step succeeds: if one
  // fails, a retry can still find the tenant and finish instead of leaving a
  // tombstone whose data can never be reached by this operation again.
  const tenant = await updateEmbedTenant(projectId, tenantId, { enabled: false });
  if (!tenant) return false;
  await revokeTenantMcpGrantsForTenant(
    projectId,
    tenant.tenantKey,
    userActor(userId),
    "tenant-disabled",
  );
  await deleteEmbedTenantEndUserData(projectId, tenant.tenantKey);
  await deleteEmbedTenant(projectId, tenantId);
  return true;
}

/**
 * Upserts the customer backend's tenant list (`syncEmbedTenants`), and ends
 * the MCP sign-ins of every tenant in it that is now disabled.
 */
export async function syncTenants(
  projectId: string,
  tenants: Parameters<typeof syncEmbedTenants>[1],
  actor: AuditActor,
) {
  const { disabled, ...counts } = await syncEmbedTenants(projectId, tenants);
  for (const tenantKey of await tenantKeysWithLiveTenantMcpGrants(projectId, disabled)) {
    await revokeTenantMcpGrantsForTenant(projectId, tenantKey, actor, "tenant-disabled");
  }
  return counts;
}

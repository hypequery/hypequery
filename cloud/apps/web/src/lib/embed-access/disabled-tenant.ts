import { findEmbedTenant } from "./store";

/**
 * Whether a project has disabled or removed this customer.
 *
 * An API key or an MCP connection may name a customer the project never
 * registered (only end-user tokens need a registered one), so "not
 * registered" is not "disabled". Once a customer is registered, disabling or
 * removing it ends every credential's access to it on the next request, not
 * only its end users'.
 */
export async function isTenantDisabled(projectId: string, tenantId: string): Promise<boolean> {
  const tenant = await findEmbedTenant(projectId, tenantId);
  return tenant !== null && !tenant.enabled;
}

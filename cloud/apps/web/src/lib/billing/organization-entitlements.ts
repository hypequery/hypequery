import { hasEntitlement, type Entitlement } from "@/lib/entitlements/entitlements";

import { readOrganizationPlan } from "./organization-plan";

/**
 * Whether an organisation's plan includes a feature. On our hosted deployment
 * that is the plan it pays for; on a self-hosted instance it is the
 * instance's, from its licence key, whichever organisation asks.
 */
export async function organizationHasEntitlement(
  organizationId: string,
  entitlement: Entitlement,
): Promise<boolean> {
  const { tier } = await readOrganizationPlan(organizationId);
  return hasEntitlement(tier, entitlement);
}

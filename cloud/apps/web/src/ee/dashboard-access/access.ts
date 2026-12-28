import { organizationHasEntitlement } from "@/lib/billing/organization-entitlements";

/**
 * Making groups and limiting tags to them is an enterprise feature. Keeping a
 * limit in force is not part of it (`lib/dashboards/access.ts`), so nothing opens
 * up when a licence ends.
 */
export const DASHBOARD_ACCESS_NOT_IN_PLAN =
  "This organisation's plan doesn't include dashboard access by group. Existing limits stay in force.";

export function dashboardAccessEnabled(organizationId: string): Promise<boolean> {
  return organizationHasEntitlement(organizationId, "dashboard-access");
}

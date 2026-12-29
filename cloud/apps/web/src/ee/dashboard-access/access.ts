import { organizationHasEntitlement } from "@/lib/billing/organization-entitlements";

/**
 * Making groups and limiting tags to them is an enterprise feature. Keeping a
 * limit in force is not part of it (`lib/dashboards/access.ts`), so nothing opens
 * up when a licence ends.
 */
export const DASHBOARD_ACCESS_NOT_IN_PLAN =
  "This organisation's plan doesn't include dashboard access by group. Existing limits stay in force.";

/** Groups are shared by dashboard and dataset limits, so either feature is enough to make them. */
export const MEMBER_GROUPS_NOT_IN_PLAN =
  "This organisation's plan doesn't include groups of members. Existing limits stay in force.";

export async function memberGroupsEnabled(organizationId: string): Promise<boolean> {
  return (
    (await dashboardAccessEnabled(organizationId)) ||
    (await organizationHasEntitlement(organizationId, "dataset-access"))
  );
}

export function dashboardAccessEnabled(organizationId: string): Promise<boolean> {
  return organizationHasEntitlement(organizationId, "dashboard-access");
}

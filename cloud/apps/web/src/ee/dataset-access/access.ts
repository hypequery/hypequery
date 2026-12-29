import { organizationHasEntitlement } from "@/lib/billing/organization-entitlements";

/**
 * Limiting a dataset to groups is an enterprise feature. Keeping a limit in
 * force is not part of it (`lib/dataset-access`), so nothing opens up when a
 * licence ends.
 */
export const DATASET_ACCESS_NOT_IN_PLAN =
  "This organisation's plan doesn't include dataset access by group. Existing limits stay in force.";

export function datasetAccessEnabled(organizationId: string): Promise<boolean> {
  return organizationHasEntitlement(organizationId, "dataset-access");
}

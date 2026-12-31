import { organizationHasEntitlement } from "@/lib/billing/organization-entitlements";

/**
 * Setting a period of your own is an enterprise feature of a self-hosted
 * instance; every hosted plan has it. Applying a saved one is not part of it:
 * the clean-up jobs and the app's queries (`lib/retention`) use what is saved
 * with or without a licence, so a licence that ends deletes nothing early.
 */
export const CUSTOM_RETENTION_NOT_IN_PLAN =
  "This organisation's plan doesn't include custom data retention. You can still return a period to its default.";

export function customRetentionEnabled(organizationId: string): Promise<boolean> {
  return organizationHasEntitlement(organizationId, "custom-data-retention");
}

import { organizationHasEntitlement } from "@/lib/billing/organization-entitlements";

/**
 * Reading the audit log is an enterprise feature of a self-hosted instance;
 * every hosted plan has it (decision 0034 §4). Recording is not part of it:
 * every instance writes its audit events (`lib/audit`), so a licence added
 * later shows the whole history.
 */
export const AUDIT_LOG_VIEWER_UNLICENSED =
  "Reading the audit log needs a hypequery self-hosted licence. Events are still recorded.";

export function auditLogViewerEnabled(organizationId: string): Promise<boolean> {
  return organizationHasEntitlement(organizationId, "audit-log-viewer");
}

export function auditLogExportEnabled(organizationId: string): Promise<boolean> {
  return organizationHasEntitlement(organizationId, "audit-log-export");
}

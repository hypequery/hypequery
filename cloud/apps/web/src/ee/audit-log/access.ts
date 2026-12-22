import { instanceHasEntitlement } from "@/lib/entitlements/instance";

type Environment = Readonly<Record<string, string | undefined>>;

/**
 * Reading the audit log is a paid feature of a self-hosted instance; every
 * hosted plan has it (decision 0034 §4). Recording is not part of it: every
 * instance writes its audit events (`lib/audit`), so a licence added later
 * shows the whole history.
 */
export const AUDIT_LOG_VIEWER_UNLICENSED =
  "Reading the audit log needs a hypequery self-hosted licence. Events are still recorded.";

export function auditLogViewerEnabled(environment: Environment = process.env): boolean {
  return instanceHasEntitlement("audit-log-viewer", environment);
}

export function auditLogExportEnabled(environment: Environment = process.env): boolean {
  return instanceHasEntitlement("audit-log-export", environment);
}

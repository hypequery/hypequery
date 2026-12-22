import { auditActionLabel } from "@/lib/audit/events";
import { listAuditEvents, type AuditCursor, type AuditEventView } from "@/lib/audit/store";

import type { AuditLogRow } from "./audit-log-table";
import { auditActorLabel, auditEventSummary } from "./view";

/** One page of an organisation's audit log, newest first. Callers check `auditLogViewerEnabled`. */
export function readAuditLog(
  organizationId: string,
  options: { readonly cursor?: AuditCursor | null; readonly limit?: number } = {},
) {
  return listAuditEvents(organizationId, options);
}

/** An event as the table shows it. */
export function auditLogRow(event: AuditEventView): AuditLogRow {
  return {
    id: event.id,
    createdAt: new Date(event.createdAt).toISOString(),
    actor: auditActorLabel(event),
    action: auditActionLabel(event.action),
    summary: auditEventSummary(event),
  };
}

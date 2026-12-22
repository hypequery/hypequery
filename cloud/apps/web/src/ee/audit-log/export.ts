import { auditActionLabel } from "@/lib/audit/events";
import { decodeAuditCursor, listAuditEvents, type AuditEventView } from "@/lib/audit/store";

import { auditActorLabel, auditEventSummary } from "./view";

export const AUDIT_EXPORT_FORMATS = ["csv", "ndjson"] as const;
export type AuditExportFormat = (typeof AUDIT_EXPORT_FORMATS)[number];

export const AUDIT_EXPORT_CONTENT_TYPES: Readonly<Record<AuditExportFormat, string>> = {
  csv: "text/csv; charset=utf-8",
  ndjson: "application/x-ndjson; charset=utf-8",
};

const EXPORT_PAGE_SIZE = 100;

export const AUDIT_CSV_COLUMNS = [
  "time",
  "actor",
  "actor_type",
  "actor_email",
  "action",
  "action_label",
  "target_type",
  "target_id",
  "project_id",
  "summary",
  "metadata",
] as const;

/**
 * One CSV field. A value a spreadsheet would run as a formula is prefixed
 * with an apostrophe: audit text includes names members chose.
 */
export function csvField(value: string | null): string {
  if (value === null || value === "") return "";
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return /[",\r\n]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
}

export function auditCsvRow(event: AuditEventView): string {
  return [
    event.createdAt,
    auditActorLabel(event),
    event.actorType,
    event.actorEmail,
    event.action,
    auditActionLabel(event.action),
    event.targetType,
    event.targetId,
    event.projectId,
    auditEventSummary(event),
    JSON.stringify(event.metadata),
  ]
    .map(csvField)
    .join(",");
}

/** The whole event as stored, one JSON object per line, for a log pipeline. */
export function auditJsonLine(event: AuditEventView): string {
  return JSON.stringify(event);
}

type Page = { readonly events: readonly AuditEventView[]; readonly nextCursor: string | null };
export type AuditExportReader = (cursor: string | null) => Promise<Page>;

/**
 * Every event of the organisation, newest first, as lines. It reads a page
 * at a time, so the export's size is bounded by audit retention and not by
 * memory.
 */
export async function* auditExportLines(
  format: AuditExportFormat,
  read: AuditExportReader,
): AsyncGenerator<string> {
  if (format === "csv") yield `${AUDIT_CSV_COLUMNS.join(",")}\r\n`;
  let cursor: string | null = null;
  do {
    const page: Page = await read(cursor);
    for (const event of page.events) {
      yield format === "csv" ? `${auditCsvRow(event)}\r\n` : `${auditJsonLine(event)}\n`;
    }
    cursor = page.nextCursor;
  } while (cursor);
}

/** The export as a response body. Callers check `auditLogExportEnabled`. */
export function exportAuditLog(
  organizationId: string,
  format: AuditExportFormat,
): ReadableStream<Uint8Array> {
  const lines = auditExportLines(format, (cursor) =>
    listAuditEvents(organizationId, {
      cursor: decodeAuditCursor(cursor),
      limit: EXPORT_PAGE_SIZE,
    }),
  );
  const encoder = new TextEncoder();
  return new ReadableStream({
    async pull(controller) {
      try {
        const next = await lines.next();
        if (next.done) controller.close();
        else controller.enqueue(encoder.encode(next.value));
      } catch (error) {
        controller.error(error);
      }
    },
    async cancel() {
      await lines.return(undefined);
    },
  });
}

export function auditExportFilename(format: AuditExportFormat, now: Date): string {
  return `audit-log-${now.toISOString().slice(0, 10)}.${format}`;
}

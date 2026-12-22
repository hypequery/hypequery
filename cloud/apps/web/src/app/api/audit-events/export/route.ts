import { NextResponse } from "next/server";

import { auditLogExportEnabled } from "@/ee/audit-log/access";
import {
  AUDIT_EXPORT_CONTENT_TYPES,
  AUDIT_EXPORT_FORMATS,
  auditExportFilename,
  exportAuditLog,
  type AuditExportFormat,
} from "@/ee/audit-log/export";
import { can } from "@/lib/organizations/capabilities";
import { getOrganizationRequestContext } from "@/lib/organizations/request-context";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const noStoreHeaders = { "Cache-Control": "no-store" };

function json(body: unknown, status: number) {
  return NextResponse.json(body, { status, headers: noStoreHeaders });
}

/**
 * The active organisation's whole audit log as a file: CSV, or `?format=ndjson`
 * for a log pipeline. Admins only. A paid feature when self-hosted (decision
 * 0034 §4); without it the route does not exist.
 */
export async function GET(request: Request) {
  if (!auditLogExportEnabled()) return json({ error: "Not found." }, 404);
  const context = await getOrganizationRequestContext(request);
  if (!context) return json({ error: "Select an organisation to continue." }, 401);
  if (!can(context.membership.role, "audit:read")) {
    return json({ error: "Ask an organisation owner or admin to export the audit log." }, 403);
  }

  const requested = new URL(request.url).searchParams.get("format") ?? "csv";
  if (!(AUDIT_EXPORT_FORMATS as readonly string[]).includes(requested)) {
    return json({ error: "format must be csv or ndjson." }, 400);
  }
  const format = requested as AuditExportFormat;

  return new Response(exportAuditLog(context.organization.id, format), {
    headers: {
      ...noStoreHeaders,
      "Content-Type": AUDIT_EXPORT_CONTENT_TYPES[format],
      "Content-Disposition": `attachment; filename="${auditExportFilename(format, new Date())}"`,
      "X-Content-Type-Options": "nosniff",
    },
  });
}

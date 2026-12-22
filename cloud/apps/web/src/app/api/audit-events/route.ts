import { NextResponse } from "next/server";
import { AUDIT_LOG_NOT_IN_PLAN, auditLogViewerEnabled } from "@/ee/audit-log/access";
import { readAuditLog } from "@/ee/audit-log/viewer";
import { decodeAuditCursor } from "@/lib/audit/store";
import { can } from "@/lib/organizations/capabilities";
import { getOrganizationRequestContext } from "@/lib/organizations/request-context";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const noStoreHeaders = { "Cache-Control": "no-store" };

function json(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: noStoreHeaders });
}

/** The active organization's audit log, newest first. Admins only. */
export async function GET(request: Request) {
  const context = await getOrganizationRequestContext(request);
  if (!context) return json({ error: "Select an organisation to continue." }, 401);
  if (!can(context.membership.role, "audit:read")) {
    return json({ error: "Ask an organisation owner or admin to view the audit log." }, 403);
  }
  // 402 as operations answer it (`PLAN_FEATURE_REQUIRED`), and after the role as they do.
  if (!(await auditLogViewerEnabled(context.organization.id))) {
    return json({ error: AUDIT_LOG_NOT_IN_PLAN }, 402);
  }

  const parameter = new URL(request.url).searchParams.get("cursor");
  const cursor = decodeAuditCursor(parameter);
  if (parameter && !cursor) return json({ error: "Invalid cursor." }, 400);

  try {
    return json(await readAuditLog(context.organization.id, { cursor }));
  } catch {
    return json({ error: "Could not load the audit log." }, 500);
  }
}

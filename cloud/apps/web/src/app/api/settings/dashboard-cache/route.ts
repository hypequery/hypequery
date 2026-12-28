import { NextResponse } from "next/server";
import { z } from "zod";

import { recordAuditEvent } from "@/lib/audit/store";
import { userActor } from "@/lib/audit/events";
import { readJson } from "@/lib/http/bounded-body";
import { isSameOriginRequest } from "@/lib/http/same-origin";
import { can } from "@/lib/organizations/capabilities";
import { getOrganizationRequestContext } from "@/lib/organizations/request-context";
import {
  MAX_DASHBOARD_CACHE_SECONDS,
  saveDashboardCacheSeconds,
} from "@/lib/projects/dashboard-cache";
import { getDefaultDeploymentTarget } from "@/lib/projects/provisioning";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const noStoreHeaders = { "Cache-Control": "no-store" };
const error = (message: string, status: number) =>
  NextResponse.json({ error: message }, { status, headers: noStoreHeaders });

const bodySchema = z
  .object({
    // Null is the 60 s default; 0 runs every tile fresh.
    seconds: z.number().int().min(0).max(MAX_DASHBOARD_CACHE_SECONDS).nullable(),
  })
  .strict();

/** Settings › Dashboards: how long dashboard tiles keep results, for every dataset. */
export async function PUT(request: Request) {
  if (!isSameOriginRequest(request)) return error("Invalid request origin.", 403);
  const context = await getOrganizationRequestContext(request);
  if (!context) return error("Select an organisation to continue.", 401);
  if (!can(context.membership.role, "deployment:publish"))
    return error("Your role cannot change dashboard settings.", 403);
  const parsed = bodySchema.safeParse(await readJson(request));
  if (!parsed.success)
    return error(
      `Enter whole seconds from 0 to ${MAX_DASHBOARD_CACHE_SECONDS}, or leave it blank for the default.`,
      400,
    );
  const target = await getDefaultDeploymentTarget(context.organization.id, request.headers);
  if (!target) return error("Create an organisation deployment target first.", 409);
  const { seconds } = parsed.data;
  await saveDashboardCacheSeconds(target.project.id, seconds);
  await recordAuditEvent({
    organizationId: context.organization.id,
    projectId: target.project.id,
    actor: userActor(context.session.user.id),
    action: "dashboards.cache_changed",
    targetType: "project",
    targetId: target.project.slug,
    metadata: { seconds: seconds ?? "default" },
  });
  return NextResponse.json({ seconds }, { headers: noStoreHeaders });
}

import { NextResponse } from "next/server";

import { readProjectActivationSummary } from "@/lib/activation/store";
import { can } from "@/lib/organizations/capabilities";
import { getOrganizationRequestContext } from "@/lib/organizations/request-context";
import { getDefaultDeploymentTarget } from "@/lib/projects/provisioning";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const headers = { "Cache-Control": "no-store" };
const error = (message: string, status: number) =>
  NextResponse.json({ error: message }, { status, headers });

/** Resumable setup state for the selected project. Event keys and request IDs never leave. */
export async function GET(request: Request) {
  const context = await getOrganizationRequestContext(request);
  if (!context) return error("Select an organisation to continue.", 401);
  if (!can(context.membership.role, "workspace:view"))
    return error("Your role cannot view project setup.", 403);
  const target = await getDefaultDeploymentTarget(context.organization.id, request.headers);
  if (!target) return error("No deployment target has been provisioned.", 404);
  return NextResponse.json(await readProjectActivationSummary(target.project.id), { headers });
}

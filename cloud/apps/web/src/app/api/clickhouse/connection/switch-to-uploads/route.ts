import { NextResponse } from "next/server";

import { switchProjectToUploads } from "@/lib/project-connection/connection-service";
import { isSameOriginRequest } from "@/lib/http/same-origin";
import { getOrganizationRequestContext } from "@/lib/organizations/request-context";
import { getDefaultDeploymentTarget } from "@/lib/projects/provisioning";
import { can } from "@/lib/organizations/capabilities";
import { uploadAvailability } from "@/lib/uploads/availability";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const noStoreHeaders = { "Cache-Control": "no-store" };
const error = (message: string, status: number) =>
  NextResponse.json({ error: message }, { status, headers: noStoreHeaders });

/** Decision 0023: a confirmed switch from the project's own ClickHouse to uploaded files. */
export async function POST(request: Request) {
  if (!isSameOriginRequest(request)) return error("Invalid request origin.", 403);
  const context = await getOrganizationRequestContext(request);
  if (!context) return error("Select an organisation to continue.", 401);
  if (!can(context.membership.role, "connection:manage"))
    return error("Ask an organisation owner or admin to update this connection.", 403);
  const target = await getDefaultDeploymentTarget(context.organization.id, request.headers);
  if (!target) return error("Create an organisation deployment target first.", 409);
  // The button shows only when uploads are available; a direct request must not
  // remove the project's connection when files can't replace it.
  if (!(await uploadAvailability()))
    return error("Uploading files isn't available for this organisation yet.", 409);
  try {
    const outcome = await switchProjectToUploads({
      organizationId: context.organization.id,
      userId: context.session.user.id,
      target,
    });
    if (outcome.status === "switch-locked") return error(outcome.message, 409);
    return NextResponse.json({ switched: true }, { headers: noStoreHeaders });
  } catch (failure) {
    console.error(failure);
    return error("Could not switch to uploaded files.", 500);
  }
}

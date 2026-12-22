import { NextResponse } from "next/server";

import {
  deploymentLiveStatus,
  readDeploymentLiveStatusInputs,
} from "@/lib/deployments/live-status";
import { can } from "@/lib/organizations/capabilities";
import { getOrganizationRequestContext } from "@/lib/organizations/request-context";
import { getDefaultDeploymentTarget } from "@/lib/projects/provisioning";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const noStoreHeaders = { "Cache-Control": "no-store" };

/**
 * A compact token for the live deployment views. They poll this and refresh
 * the route only when it changes, instead of re-rendering on a timer.
 */
export async function GET(request: Request) {
  const context = await getOrganizationRequestContext(request);
  if (!context) {
    return NextResponse.json(
      { error: "Select an organisation to continue." },
      { status: 401, headers: noStoreHeaders },
    );
  }
  if (!can(context.membership.role, "workspace:view")) {
    return NextResponse.json(
      { error: "Your role cannot view deployment state." },
      { status: 403, headers: noStoreHeaders },
    );
  }
  const target = await getDefaultDeploymentTarget(context.organization.id, request.headers);
  if (!target) {
    return NextResponse.json(
      { error: "No deployment target has been provisioned." },
      { status: 404, headers: noStoreHeaders },
    );
  }
  const inputs = await readDeploymentLiveStatusInputs(target.project);
  return NextResponse.json(deploymentLiveStatus(target.project, inputs), {
    headers: noStoreHeaders,
  });
}

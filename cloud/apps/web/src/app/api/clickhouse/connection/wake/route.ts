import { NextResponse } from "next/server";

import { can } from "@/lib/organizations/capabilities";
import { getOrganizationRequestContext } from "@/lib/organizations/request-context";
import { wakeProjectConnection } from "@/lib/project-connection/wake";
import { getDefaultDeploymentTarget } from "@/lib/projects/provisioning";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
// An idle ClickHouse Cloud service can take a while to resume.
export const maxDuration = 60;

const noStoreHeaders = { "Cache-Control": "no-store" };

/**
 * Pings the selected project's ClickHouse when the app opens, so an idle
 * service is resuming before anyone opens a chart or asks a question, and the
 * shell can say up front when it can't be reached. Read-only (`SELECT 1`)
 * through the stored credential; only the verdict leaves the server.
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
      { error: "You don't have access to this workspace." },
      { status: 403, headers: noStoreHeaders },
    );
  }

  const target = await getDefaultDeploymentTarget(context.organization.id, request.headers);
  if (!target) {
    return NextResponse.json(
      { error: "Create an organisation deployment target first." },
      { status: 409, headers: noStoreHeaders },
    );
  }

  try {
    const outcome = await wakeProjectConnection(target);
    return NextResponse.json(
      { projectId: target.project.id, ...outcome },
      { headers: noStoreHeaders },
    );
  } catch (error) {
    console.error("Pinging the project's ClickHouse failed.", error);
    return NextResponse.json(
      { error: "Could not check the ClickHouse connection." },
      { status: 500, headers: noStoreHeaders },
    );
  }
}

import { NextResponse } from "next/server";
import { can } from "@/lib/organizations/capabilities";

import { testProjectConnection } from "@/lib/project-connection/connection-service";
import { getOrganizationRequestContext } from "@/lib/organizations/request-context";
import { getDefaultDeploymentTarget } from "@/lib/projects/provisioning";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const noStoreHeaders = { "Cache-Control": "no-store" };

/**
 * Re-checks the saved connection's user against what the app relies on, so a
 * `readonly = 1` connection saved before setup warned about it is warned about
 * now. Runs the same read-only profile and capability probes as the connection test, with the
 * stored credential; only the verdict leaves the server, never the password.
 */
export async function GET(request: Request) {
  const context = await getOrganizationRequestContext(request);
  if (!context) {
    return NextResponse.json(
      { error: "Select an organisation to continue." },
      { status: 401, headers: noStoreHeaders },
    );
  }

  // It probes ClickHouse with the stored credential: members who see the workspace only.
  if (!can(context.membership.role, "workspace:view")) {
    return NextResponse.json(
      { error: "Your role cannot view the connection." },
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
    const outcome = await testProjectConnection(target);
    if (outcome.status === "not-saved") {
      return NextResponse.json(
        { error: "No ClickHouse connection has been saved." },
        { status: 404, headers: noStoreHeaders },
      );
    }
    if (outcome.status === "failed") {
      return NextResponse.json(
        { error: outcome.error.message },
        { status: 502, headers: noStoreHeaders },
      );
    }
    return NextResponse.json({ access: outcome.access }, { headers: noStoreHeaders });
  } catch (error) {
    console.error("Could not check the ClickHouse connection.", error);
    return NextResponse.json(
      { error: "Could not check the ClickHouse connection." },
      { status: 500, headers: noStoreHeaders },
    );
  }
}

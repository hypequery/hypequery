import { NextResponse } from "next/server";
import { z } from "zod";

import { revokeDeploymentCredential } from "@/lib/deployment-credentials/store";
import { isSameOriginRequest } from "@/lib/http/same-origin";
import { getOrganizationRequestContext } from "@/lib/organizations/request-context";
import { getDefaultDeploymentTarget } from "@/lib/projects/provisioning";
import { can } from "@/lib/organizations/capabilities";
import { userActor } from "@/lib/audit/events";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const noStoreHeaders = { "Cache-Control": "no-store" };
const credentialIdSchema = z.string().uuid();

export async function DELETE(
  request: Request,
  context: { params: Promise<{ credentialId: string }> },
) {
  if (!isSameOriginRequest(request)) {
    return NextResponse.json(
      { error: "Invalid request origin." },
      { status: 403, headers: noStoreHeaders },
    );
  }

  const organizationContext = await getOrganizationRequestContext(request);
  if (!organizationContext) {
    return NextResponse.json(
      { error: "Select an organisation to continue." },
      { status: 401, headers: noStoreHeaders },
    );
  }
  if (!can(organizationContext.membership.role, "credentials:manage")) {
    return NextResponse.json(
      {
        error: "Ask an organisation owner or admin to revoke deployment credentials.",
      },
      { status: 403, headers: noStoreHeaders },
    );
  }

  const target = await getDefaultDeploymentTarget(
    organizationContext.organization.id,
    request.headers,
  );
  if (!target) {
    return NextResponse.json(
      { error: "No deployment target has been provisioned." },
      { status: 409, headers: noStoreHeaders },
    );
  }

  const { credentialId } = await context.params;
  const parsedId = credentialIdSchema.safeParse(credentialId);
  if (!parsedId.success) {
    return NextResponse.json(
      { error: "Deployment credential not found." },
      { status: 404, headers: noStoreHeaders },
    );
  }

  try {
    const revoked = await revokeDeploymentCredential(target.project.id, parsedId.data, {
      actor: userActor(organizationContext.session.user.id),
    });
    if (!revoked) {
      return NextResponse.json(
        { error: "Deployment credential not found or already revoked." },
        { status: 404, headers: noStoreHeaders },
      );
    }
    return NextResponse.json({ revoked: true }, { headers: noStoreHeaders });
  } catch {
    return NextResponse.json(
      { error: "Could not revoke the deployment credential." },
      { status: 500, headers: noStoreHeaders },
    );
  }
}

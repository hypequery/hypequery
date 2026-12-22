import { NextResponse } from "next/server";
import { z } from "zod";
import { revokeGatewayCredential } from "@/lib/gateway-credentials/store";
import { isSameOriginRequest } from "@/lib/http/same-origin";
import { getOrganizationRequestContext } from "@/lib/organizations/request-context";
import { getDefaultDeploymentTarget } from "@/lib/projects/provisioning";
import { revokeMcpOAuthGrant } from "@/lib/mcp-oauth/provider-grants";
import { can } from "@/lib/organizations/capabilities";
import { userActor } from "@/lib/audit/events";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const noStoreHeaders = { "Cache-Control": "no-store" };
const credentialIdSchema = z.string().uuid();

function json(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: noStoreHeaders });
}

export async function DELETE(
  request: Request,
  context: { params: Promise<{ credentialId: string }> },
) {
  if (!isSameOriginRequest(request)) {
    return json({ error: "Invalid request origin." }, 403);
  }

  const organizationContext = await getOrganizationRequestContext(request);
  if (!organizationContext) {
    return json({ error: "Select an organisation to continue." }, 401);
  }
  if (!can(organizationContext.membership.role, "credentials:manage")) {
    return json(
      {
        error: "Ask an organisation owner or admin to revoke gateway credentials.",
      },
      403,
    );
  }

  const target = await getDefaultDeploymentTarget(
    organizationContext.organization.id,
    request.headers,
  );
  if (!target) {
    return json({ error: "No project has been created yet." }, 409);
  }

  const { credentialId } = await context.params;
  const parsedId = credentialIdSchema.safeParse(credentialId);
  if (!parsedId.success) {
    return json({ error: "Gateway credential not found." }, 404);
  }

  try {
    const actor = userActor(organizationContext.session.user.id);
    const revoked =
      (await revokeGatewayCredential(target.project.id, parsedId.data, { actor })) ||
      (await revokeMcpOAuthGrant(target.project.id, parsedId.data, actor));
    return revoked
      ? json({ revoked: true })
      : json({ error: "Gateway credential not found or already revoked." }, 404);
  } catch {
    return json({ error: "Could not revoke the gateway credential." }, 500);
  }
}

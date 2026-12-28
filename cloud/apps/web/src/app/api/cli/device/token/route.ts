import { NextResponse } from "next/server";
import { z } from "zod";

import { cliDeploymentFields } from "@/lib/cli-auth/deployment";
import { DEVICE_CODE_GRANT_TYPE, isDeviceCode } from "@/lib/cli-auth/device-code";
import { readDeviceParameters } from "@/lib/cli-auth/device-request";
import { pollDeviceAuthorization, restoreDeviceApproval } from "@/lib/cli-auth/device-store";
import { cliCloudOrigin } from "@/lib/cli-auth/origin";
import { ManagementTokenRefusedError, createManagementToken } from "@/lib/management-tokens/store";
import { effectiveCapabilities } from "@/lib/management-tokens/token";
import { projectProtocolTarget } from "@/lib/projects/protocol-target";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const noStoreHeaders = { "Cache-Control": "no-store" };
const tokenSchema = z.object({
  grant_type: z.literal(DEVICE_CODE_GRANT_TYPE),
  device_code: z.string().max(128),
  client_id: z.string().max(128).optional(),
});

function failure(error: string, extra: Record<string, unknown> = {}) {
  return NextResponse.json({ error, ...extra }, { status: 400, headers: noStoreHeaders });
}

/**
 * The CLI polls here with its device code (RFC 8628 §3.4–3.5). Once a
 * member has approved, the first poll claims the approval and receives the
 * same management token (`hqmt_v1_`) loopback sign-in issues: user-bound,
 * capped at the approver's live role and re-checked on every call. No 12-hour
 * `hqdp_` deploy credential: management tokens deploy too.
 */
export async function POST(request: Request) {
  const parameters = await readDeviceParameters(request);
  if (parameters && parameters.grant_type !== DEVICE_CODE_GRANT_TYPE) {
    return failure("unsupported_grant_type");
  }
  const parsed = tokenSchema.safeParse(parameters);
  if (!parsed.success) return failure("invalid_request");
  if (!isDeviceCode(parsed.data.device_code)) return failure("invalid_grant");

  // Read before the poll can claim an approval: after the token is minted
  // nothing may fail, or a live token would exist that nobody received.
  const origin = cliCloudOrigin();
  const poll = await pollDeviceAuthorization({ deviceCode: parsed.data.device_code });
  switch (poll.kind) {
    case "authorization_pending":
      return failure("authorization_pending", { interval: poll.interval });
    case "slow_down":
      return failure("slow_down", { interval: poll.interval });
    case "access_denied":
      return failure("access_denied", { error_description: "The sign-in was denied." });
    case "expired_token":
      return failure("expired_token", {
        error_description: "The sign-in expired. Run the login command again.",
      });
    case "invalid_grant":
      return failure("invalid_grant");
    case "approved":
      break;
  }

  const approval = poll.authorization;
  let issued;
  try {
    issued = await createManagementToken({
      userId: approval.userId,
      organizationId: approval.organizationId,
      projectId: approval.projectLimited ? approval.project!.id : null,
      label: "hypequery CLI device sign-in",
      createdVia: "device",
      capabilities: approval.requestedCapabilities,
      auditMetadata: { deviceSignInId: approval.id },
    });
  } catch (error) {
    // The approver left, or their role no longer covers the cap, since approving.
    if (error instanceof ManagementTokenRefusedError) {
      return failure("access_denied", { error_description: error.message });
    }
    // Nothing was issued: hand the approval back so the next poll can mint.
    await restoreDeviceApproval({ id: approval.id }).catch(() => false);
    throw error;
  }
  const expiresIn = Math.floor((issued.expiresAt.getTime() - issued.createdAt.getTime()) / 1_000);
  return NextResponse.json(
    {
      access_token: issued.token,
      token_type: "Bearer",
      expires_in: expiresIn,
      expires_at: issued.expiresAt.toISOString(),
      // The same fields loopback sign-in returns, so the CLI stores either alike.
      management_token: issued.token,
      management_token_expires_at: issued.expiresAt.toISOString(),
      management_api: `${origin}/v1`,
      organization_id: issued.organizationId,
      project: approval.project?.slug ?? null,
      project_limited: approval.projectLimited,
      capabilities: effectiveCapabilities(issued.role, issued.capabilities),
      // Deploys go to this project with no further flags, as after loopback
      // sign-in: the only one the token reaches, or the default when it
      // reaches them all. Read live at mint time.
      ...(approval.project
        ? cliDeploymentFields(origin, projectProtocolTarget(approval.project.protocolName))
        : {}),
    },
    { headers: noStoreHeaders },
  );
}

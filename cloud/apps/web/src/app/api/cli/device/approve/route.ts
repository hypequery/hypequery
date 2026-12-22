import { NextResponse } from "next/server";
import { z } from "zod";

import { isDeviceGrantRefusal, resolveDeviceGrant } from "@/lib/cli-auth/device-approval";
import { normalizeUserCode } from "@/lib/cli-auth/device-code";
import { consumeDeviceLookup } from "@/lib/cli-auth/device-rate-limit";
import {
  approveDeviceAuthorization,
  denyDeviceAuthorization,
  findPendingDeviceAuthorization,
} from "@/lib/cli-auth/device-store";
import { readCliJson } from "@/lib/cli-auth/request-body";
import { canAuthorizeCli } from "@/lib/management-tokens/policy";
import { isSameOriginRequest } from "@/lib/http/same-origin";
import { getOrganizationRequestContext } from "@/lib/organizations/request-context";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const noStoreHeaders = { "Cache-Control": "no-store" };
const approveSchema = z.object({
  userCode: z.string().max(32),
  /** The organisation the approval page showed; it must still be the session's. */
  organizationId: z.string().min(1).max(128),
  decision: z.enum(["approve", "deny"]),
  /** The default project when the CLI didn't limit the token to one. */
  projectId: z.string().min(1).max(128).optional(),
});
const UNUSABLE_CODE =
  "This code has expired or was already used. Run the login command again for a new one.";

function json(body: Record<string, unknown>, status = 200, headers: HeadersInit = noStoreHeaders) {
  return NextResponse.json(body, { status, headers });
}

/**
 * A signed-in member approves or denies a device sign-in by its user
 * code. Each call counts against the member's lookup limit, and the code
 * moves out of `pending` at most once.
 */
export async function POST(request: Request) {
  if (!isSameOriginRequest(request)) return json({ error: "Invalid request origin." }, 403);

  const context = await getOrganizationRequestContext(request);
  if (!context) return json({ error: "Sign in and select an organisation to continue." }, 401);
  if (!canAuthorizeCli(context.membership.role)) {
    return json(
      { error: "Your role can't sign in the CLI. Ask an organisation Admin to change it." },
      403,
    );
  }

  const parsed = approveSchema.safeParse(await readCliJson(request));
  const userCode = parsed.success ? normalizeUserCode(parsed.data.userCode) : null;
  if (!parsed.success || !userCode) {
    return json({ error: "Enter the code shown in your terminal." }, 400);
  }
  // The member switched organisation since the page rendered: what it showed
  // is no longer what approving would grant.
  if (parsed.data.organizationId !== context.organization.id) {
    return json(
      { error: "Your organisation changed since this page loaded. Reload it and try again." },
      409,
    );
  }

  const userId = context.session.user.id;
  const limit = await consumeDeviceLookup(userId);
  if (!limit.allowed) {
    return json({ error: "Too many attempts. Wait a minute and try again." }, 429, {
      ...noStoreHeaders,
      "Retry-After": String(limit.retryAfterSeconds),
    });
  }

  const pending = await findPendingDeviceAuthorization({ userCode });
  if (!pending) return json({ error: UNUSABLE_CODE }, 404);

  if (parsed.data.decision === "deny") {
    return (await denyDeviceAuthorization({ userCode }))
      ? json({ status: "denied" })
      : json({ error: UNUSABLE_CODE }, 404);
  }

  const grant = await resolveDeviceGrant({
    pending,
    organizationId: context.organization.id,
    role: context.membership.role,
    projectId: parsed.data.projectId ?? null,
  });
  if (isDeviceGrantRefusal(grant)) return json({ error: grant.message }, grant.status);

  const approved = await approveDeviceAuthorization({
    userCode,
    userId,
    organizationId: context.organization.id,
    projectId: grant.project?.id ?? null,
    projectLimited: grant.projectLimited,
  });
  return approved ? json({ status: "approved" }) : json({ error: UNUSABLE_CODE }, 404);
}

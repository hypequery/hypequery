import { NextResponse } from "next/server";
import { z } from "zod";

import { DEVICE_AUTHORIZATION_TTL_MS, formatUserCode } from "@/lib/cli-auth/device-code";
import { clientAddress, consumeDeviceStart } from "@/lib/cli-auth/device-rate-limit";
import { readDeviceParameters } from "@/lib/cli-auth/device-request";
import { createDeviceAuthorization } from "@/lib/cli-auth/device-store";
import { cliCloudOrigin } from "@/lib/cli-auth/origin";
import { projectSlug } from "@/lib/operations/projects";
import { CAPABILITIES } from "@/lib/organizations/capabilities";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const noStoreHeaders = { "Cache-Control": "no-store" };
const codeSchema = z.object({
  client_id: z.string().max(128).optional(),
  /**
   * Limit the management token to this project (slug); the whole organisation
   * otherwise. Slug-shaped only: the approval page shows it to the member.
   */
  project: projectSlug.optional(),
  /** Cap the management token below the approving member's role. */
  capabilities: z.array(z.string().max(64)).max(32).optional(),
});

/**
 * Starts a device sign-in (RFC 8628 §3.1–3.2). Anyone may start one;
 * nothing is granted until a member approves the user code in the browser.
 * The requested project and cap are fixed here, so the approval page shows
 * exactly what the CLI will get.
 */
export async function POST(request: Request) {
  const limit = await consumeDeviceStart(clientAddress(request.headers));
  if (!limit.allowed) {
    return NextResponse.json(
      { error: "slow_down", error_description: "Too many sign-in attempts. Try again shortly." },
      {
        status: 429,
        headers: { ...noStoreHeaders, "Retry-After": String(limit.retryAfterSeconds) },
      },
    );
  }

  const parsed = codeSchema.safeParse(await readDeviceParameters(request));
  if (!parsed.success) {
    return NextResponse.json(
      { error: "invalid_request" },
      { status: 400, headers: noStoreHeaders },
    );
  }
  const unknown = parsed.data.capabilities?.find(
    (name) => !(CAPABILITIES as readonly string[]).includes(name),
  );
  if (unknown !== undefined) {
    return NextResponse.json(
      { error: "invalid_scope", error_description: `Unknown capability "${unknown}".` },
      { status: 400, headers: noStoreHeaders },
    );
  }

  const started = await createDeviceAuthorization({
    requestedProject: parsed.data.project ?? null,
    requestedCapabilities: parsed.data.capabilities ? [...new Set(parsed.data.capabilities)] : null,
  });
  const origin = cliCloudOrigin();
  const userCode = formatUserCode(started.userCode);
  return NextResponse.json(
    {
      device_code: started.deviceCode,
      user_code: userCode,
      // No verification_uri_complete (RFC 8628 §3.2, optional): a link that
      // carries the code lets anyone who starts a sign-in send it to a member
      // to approve in one click (§5.4). The member types the code instead.
      verification_uri: `${origin}/cli/device`,
      expires_in: DEVICE_AUTHORIZATION_TTL_MS / 1_000,
      interval: started.interval,
    },
    { headers: noStoreHeaders },
  );
}

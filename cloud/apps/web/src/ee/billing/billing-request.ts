import { NextResponse } from "next/server";

import { isSameOriginRequest } from "@/lib/http/same-origin";
import { can } from "@/lib/organizations/capabilities";
import { getOrganizationRequestContext } from "@/lib/organizations/request-context";

import { stripeBilling } from "./stripe-client";

export const NO_STORE = { "Cache-Control": "no-store" };

/** Where Stripe sends the Admin back to. Settings › Billing replaces this in $-04. */
export const BILLING_RETURN_PATH = "/settings/usage";

export function billingError(error: string, status: number) {
  return NextResponse.json({ error }, { status, headers: NO_STORE });
}

export function appOrigin() {
  const configured = process.env.BETTER_AUTH_URL;
  if (!configured && process.env.NODE_ENV === "production") {
    throw new Error("BETTER_AUTH_URL is required for Stripe return URLs.");
  }
  return new URL(configured ?? "http://localhost:3000").origin;
}

/**
 * The checks every Admin billing route shares: same origin, a signed-in
 * member allowed `billing:manage`, and billing configured. Billing that isn't
 * configured answers 404, as if the routes didn't exist.
 */
export async function authorizeBillingRequest(request: Request) {
  if (!isSameOriginRequest(request)) {
    return { ok: false, response: billingError("Invalid request origin.", 403) } as const;
  }
  const context = await getOrganizationRequestContext(request);
  if (!context) return { ok: false, response: billingError("Unauthorized.", 401) } as const;
  if (!can(context.membership.role, "billing:manage")) {
    return {
      ok: false,
      response: billingError("Ask an organisation owner or admin to manage billing.", 403),
    } as const;
  }
  const billing = stripeBilling();
  if (!billing)
    return { ok: false, response: billingError("Billing is not enabled.", 404) } as const;
  return { ok: true, context, billing } as const;
}

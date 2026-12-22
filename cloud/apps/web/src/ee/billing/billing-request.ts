import { NextResponse } from "next/server";
import Stripe from "stripe";

import { instanceHasEntitlement } from "@/lib/entitlements/instance";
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

/**
 * Runs a billing route's Stripe calls, turning Stripe's refusals into answers
 * the page can show. An idempotency conflict is two choices made at once for
 * one organisation (`checkoutIdempotencyKey`); anything else Stripe refuses is
 * logged. Other failures aren't Stripe's and are thrown on.
 */
export async function answeringStripeErrors(work: () => Promise<Response>): Promise<Response> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof Stripe.errors.StripeIdempotencyError) {
      return billingError(
        "A checkout was just started for this organisation. Finish it, or try again in a few minutes.",
        409,
      );
    }
    if (error instanceof Stripe.errors.StripeError) {
      console.error("Stripe refused a billing request.", {
        type: error.type,
        code: error.code,
        requestId: error.requestId,
        message: error.message,
      });
      return billingError("Stripe couldn't complete that. Try again shortly.", 502);
    }
    throw error;
  }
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
  if (!instanceHasEntitlement("cloud-billing")) {
    return { ok: false, response: billingError("Billing is not enabled.", 404) } as const;
  }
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

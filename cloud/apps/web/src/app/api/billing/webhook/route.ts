import { NextResponse } from "next/server";
import type Stripe from "stripe";

import { stripeBilling } from "@/ee/billing/stripe-client";
import { handleStripeEvent } from "@/ee/billing/stripe-webhook";
import { readBoundedBody, RequestBodyTooLargeError } from "@/lib/http/bounded-body";

const NO_STORE = { "Cache-Control": "no-store" };

export const runtime = "nodejs";

/** Far over any event Stripe sends; anyone can post here, so the body is bounded before its signature is checked. */
const MAX_EVENT_BYTES = 1024 * 1024;

/**
 * Stripe's webhook endpoint. The signature is checked against
 * `STRIPE_WEBHOOK_SECRET` over the raw body before anything is read. A
 * non-2xx answer makes Stripe retry, so only failures worth retrying (a
 * database or Stripe error, an unconfigured price) answer 500; an event that
 * matches no organisation is recorded and answered 200.
 */
export async function POST(request: Request) {
  const billing = stripeBilling();
  if (!billing?.config.webhookSecret) {
    return NextResponse.json(
      { error: "Billing is not enabled." },
      { status: 404, headers: NO_STORE },
    );
  }
  const signature = request.headers.get("stripe-signature");
  if (!signature) {
    return NextResponse.json({ error: "Missing signature." }, { status: 400, headers: NO_STORE });
  }
  let payload: string;
  try {
    payload = await readBoundedBody(request, MAX_EVENT_BYTES);
  } catch (error) {
    return error instanceof RequestBodyTooLargeError
      ? NextResponse.json({ error: "The event is too large." }, { status: 413, headers: NO_STORE })
      : NextResponse.json({ error: "Invalid body." }, { status: 400, headers: NO_STORE });
  }

  let event: Stripe.Event;
  try {
    event = await billing.stripe.webhooks.constructEventAsync(
      payload,
      signature,
      billing.config.webhookSecret,
    );
  } catch {
    return NextResponse.json({ error: "Invalid signature." }, { status: 400, headers: NO_STORE });
  }

  try {
    const outcome = await handleStripeEvent(event, billing.stripe, billing.config);
    return NextResponse.json({ received: true, outcome }, { headers: NO_STORE });
  } catch (error) {
    console.error("stripe webhook: event failed", {
      eventId: event.id,
      eventType: event.type,
      error: error instanceof Error ? error.message : "unknown",
    });
    return NextResponse.json({ error: "Event not applied." }, { status: 500, headers: NO_STORE });
  }
}

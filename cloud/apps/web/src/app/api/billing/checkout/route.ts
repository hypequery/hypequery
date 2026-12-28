import { NextResponse } from "next/server";

import { readJson } from "@/lib/http/bounded-body";
import {
  BILLING_RETURN_PATH,
  NO_STORE,
  answeringStripeErrors,
  appOrigin,
  authorizeBillingRequest,
  billingError,
} from "@/ee/billing/billing-request";
import { isBillingInterval, isPaidPlan, priceFor } from "@/ee/billing/stripe-config";
import { effectivePlan, PAID_STATUSES } from "@/ee/billing/subscription-state";
import { readOrganizationSubscription, saveStripeCustomer } from "@/ee/billing/subscription-store";

const CHECKOUT_IDEMPOTENCY_WINDOW_MS = 5 * 60 * 1_000;

/**
 * Collapses double submits and concurrent Admin requests onto one Checkout
 * session. The key deliberately does not include the chosen plan: two choices
 * made at once must conflict at Stripe, not create two paying subscriptions.
 */
export function checkoutIdempotencyKey(organizationId: string, now = Date.now()) {
  return `hq-checkout-${organizationId}-${Math.floor(now / CHECKOUT_IDEMPOTENCY_WINDOW_MS)}`;
}

/**
 * Starts a Stripe Checkout session for a plan (`starter` or `pro`) billed
 * monthly or annually. Admins only. An organisation with a paying
 * subscription changes plan in the Customer Portal instead, so it can't end
 * up paying for two.
 */
export async function POST(request: Request): Promise<Response> {
  const authorized = await authorizeBillingRequest(request);
  if (!authorized.ok) return authorized.response;
  const { context, billing } = authorized;

  const body = (await readJson(request)) as {
    plan?: unknown;
    interval?: unknown;
  } | null;
  if (!body || !isPaidPlan(body.plan) || !isBillingInterval(body.interval)) {
    return billingError("Choose a plan (starter or pro) and an interval (month or year).", 400);
  }
  const priceId = priceFor(billing.config, body.plan, body.interval);
  if (!priceId) return billingError("That plan isn't available to buy yet.", 400);

  const organizationId = context.organization.id;
  const stored = await readOrganizationSubscription(organizationId);
  if (stored?.stripeSubscriptionId && PAID_STATUSES.has(stored.status ?? "")) {
    return billingError(
      "This organisation already has a subscription. Change plan in the billing portal.",
      409,
    );
  }
  if (!stored?.stripeSubscriptionId && effectivePlan(stored) !== "beta") {
    return billingError(
      "This organisation's plan is managed by contract. Contact hypequery to change it.",
      409,
    );
  }

  return answeringStripeErrors(async () => {
    let customerId = stored?.stripeCustomerId ?? null;
    if (!customerId) {
      const customer = await billing.stripe.customers.create(
        {
          name: context.organization.name,
          email: context.session.user.email,
          metadata: { organizationId },
        },
        { idempotencyKey: `hq-org-customer-${organizationId}` },
      );
      customerId = await saveStripeCustomer(organizationId, customer.id);
    }

    const returnUrl = `${appOrigin()}${BILLING_RETURN_PATH}`;
    const session = await billing.stripe.checkout.sessions.create(
      {
        mode: "subscription",
        customer: customerId,
        client_reference_id: organizationId,
        line_items: [{ price: priceId, quantity: 1 }],
        allow_promotion_codes: true,
        metadata: { organizationId },
        subscription_data: { metadata: { organizationId } },
        success_url: `${returnUrl}?checkout=success`,
        cancel_url: `${returnUrl}?checkout=canceled`,
      },
      { idempotencyKey: checkoutIdempotencyKey(organizationId) },
    );
    if (!session.url) return billingError("Stripe didn't return a Checkout page.", 502);
    return NextResponse.json({ url: session.url }, { headers: NO_STORE });
  });
}

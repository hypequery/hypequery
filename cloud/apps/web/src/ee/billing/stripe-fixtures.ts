import type Stripe from "stripe";

import { stripeBillingConfig } from "./stripe-config";

/** Test-only Stripe objects and configuration. No real keys: these never reach Stripe. */

export const TEST_WEBHOOK_SECRET = "whsec_test_fixture";

export const TEST_ENVIRONMENT = {
  STRIPE_SECRET_KEY: "sk_test_fixture",
  STRIPE_WEBHOOK_SECRET: TEST_WEBHOOK_SECRET,
  STRIPE_PRICE_BUILD_MONTHLY: "price_build_month",
  STRIPE_PRICE_BUILD_ANNUAL: "price_build_year",
  STRIPE_PRICE_SCALE_MONTHLY: "price_scale_month",
  STRIPE_PRICE_SCALE_ANNUAL: "price_scale_year",
} as const;

export const TEST_CONFIG = stripeBillingConfig(TEST_ENVIRONMENT)!;

export function testSubscription(
  overrides: {
    id?: string;
    customer?: string;
    status?: Stripe.Subscription.Status;
    priceId?: string;
    cancelAtPeriodEnd?: boolean;
    currentPeriodEnd?: number;
    metadata?: Record<string, string>;
  } = {},
): Stripe.Subscription {
  return {
    id: overrides.id ?? "sub_1",
    object: "subscription",
    customer: overrides.customer ?? "cus_1",
    status: overrides.status ?? "active",
    cancel_at_period_end: overrides.cancelAtPeriodEnd ?? false,
    metadata: overrides.metadata ?? {},
    items: {
      object: "list",
      has_more: false,
      url: "/v1/subscription_items",
      data: [
        {
          id: "si_1",
          object: "subscription_item",
          current_period_end: overrides.currentPeriodEnd ?? 1_800_000_000,
          price: { id: overrides.priceId ?? "price_build_month", object: "price" },
        },
      ],
    },
  } as unknown as Stripe.Subscription;
}

export function testEvent(
  type: string,
  object: Record<string, unknown>,
  id = `evt_${Math.random().toString(36).slice(2)}`,
): Stripe.Event {
  return {
    id,
    object: "event",
    type,
    api_version: "2026-10-28.endive",
    created: 1_790_000_000,
    livemode: false,
    pending_webhooks: 1,
    request: { id: null, idempotency_key: null },
    data: { object },
  } as unknown as Stripe.Event;
}

export function invoiceFor(subscriptionId: string, customer = "cus_1") {
  return {
    id: "in_1",
    object: "invoice",
    customer,
    parent: {
      type: "subscription_details",
      quote_details: null,
      subscription_details: { metadata: {}, subscription: subscriptionId },
    },
  };
}

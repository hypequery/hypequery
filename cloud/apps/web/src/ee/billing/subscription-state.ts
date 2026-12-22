import type Stripe from "stripe";

import {
  DEFAULT_ORGANIZATION_PLAN,
  isOrganizationPlan,
  type OrganizationPlan,
} from "@/lib/billing/plan-catalog";
import { planForPrice, type BillingInterval, type StripeBillingConfig } from "./stripe-config";
import type { CloudOrganizationPlan } from "@/lib/entitlements/plans";

/**
 * What a Stripe subscription status means for the plan (decision 0014 §7,
 * amended 2026-11-14 for $-02):
 *
 * - `active` and `trialing` grant the plan the price sells.
 * - `past_due` (a renewal payment failed, Stripe is retrying) keeps the plan
 *   for a grace period of `PAST_DUE_GRACE_DAYS` from the first failure. Stripe
 *   should be set to cancel the subscription once its retries are exhausted;
 *   the grace period is Cloud's own backstop if it doesn't.
 * - Everything else (`canceled`, `unpaid`, `incomplete`, `incomplete_expired`,
 *   `paused`) returns the organisation to `beta`.
 */
export const PAST_DUE_GRACE_DAYS = 14;

export const PAID_STATUSES: ReadonlySet<string> = new Set(["active", "trialing", "past_due"]);

const DAY_MS = 24 * 60 * 60 * 1000;

/** The subscription columns of `organization_subscription`, as the webhook writes them. */
export type SubscriptionState = {
  readonly plan: OrganizationPlan;
  readonly stripeCustomerId: string;
  readonly stripeSubscriptionId: string;
  readonly stripePriceId: string | null;
  readonly billingInterval: BillingInterval | null;
  readonly status: string;
  readonly cancelAtPeriodEnd: boolean;
  readonly currentPeriodEnd: Date | null;
};

export class UnknownStripePriceError extends Error {
  constructor(readonly priceId: string | null) {
    super(
      `Stripe price ${priceId ?? "(none)"} is not one of the configured STRIPE_PRICE_* values.`,
    );
    this.name = "UnknownStripePriceError";
  }
}

function idOf(value: string | { id: string } | null | undefined): string | null {
  if (!value) return null;
  return typeof value === "string" ? value : value.id;
}

/**
 * Reads a subscription Cloud fetched from Stripe. A paying subscription on a
 * price no `STRIPE_PRICE_*` names throws, so the webhook fails and Stripe
 * retries it once the configuration is fixed, rather than granting or
 * removing a plan on a guess.
 */
export function subscriptionState(
  subscription: Stripe.Subscription,
  config: StripeBillingConfig,
): SubscriptionState {
  const item = subscription.items.data[0];
  const priceId = item?.price?.id ?? null;
  const price = planForPrice(config, priceId);
  const paying = PAID_STATUSES.has(subscription.status);
  if (paying && !price) throw new UnknownStripePriceError(priceId);
  const periodEnd = item?.current_period_end;
  return {
    plan: paying && price ? price.plan : DEFAULT_ORGANIZATION_PLAN,
    stripeCustomerId: idOf(subscription.customer)!,
    stripeSubscriptionId: subscription.id,
    stripePriceId: priceId,
    billingInterval: price?.interval ?? null,
    status: subscription.status,
    cancelAtPeriodEnd: subscription.cancel_at_period_end,
    currentPeriodEnd: typeof periodEnd === "number" ? new Date(periodEnd * 1000) : null,
  };
}

/** The stored row's fields that decide the plan. */
export type StoredSubscription = {
  readonly plan: string;
  readonly stripeSubscriptionId: string | null;
  readonly status: string | null;
  readonly pastDueSince: Date | null;
};

/**
 * The plan an organisation is entitled to now. A row with no Stripe
 * subscription is an assignment made by hand and stands as stored.
 */
export function effectivePlan(
  row: StoredSubscription | null | undefined,
  now: Date = new Date(),
): CloudOrganizationPlan {
  // `self_hosted` is never honoured here: it is a self-hosted instance's plan
  // (decision 0034), resolved before this is read (`readOrganizationPlan`).
  const plan = row && isOrganizationPlan(row.plan) && row.plan !== "self_hosted" ? row.plan : null;
  if (!row || !plan) return DEFAULT_ORGANIZATION_PLAN;
  if (!row.stripeSubscriptionId) return plan;
  if (row.status === "active" || row.status === "trialing") return plan;
  if (row.status === "past_due") {
    const since = row.pastDueSince ?? now;
    return now.getTime() - since.getTime() <= PAST_DUE_GRACE_DAYS * DAY_MS
      ? plan
      : DEFAULT_ORGANIZATION_PLAN;
  }
  return DEFAULT_ORGANIZATION_PLAN;
}

/**
 * Whether an incoming subscription may replace the stored one. An
 * organisation has one subscription; a second can only appear through a
 * race between two Checkout sessions. A subscription that is still paying
 * always wins, and one that has ended only updates the row if it is the one
 * stored, so the end of a stray duplicate can't demote a paying organisation.
 */
export function mayReplaceStoredSubscription(
  stored: Pick<StoredSubscription, "stripeSubscriptionId" | "status"> | null | undefined,
  incoming: Pick<SubscriptionState, "stripeSubscriptionId" | "status">,
): boolean {
  if (!stored?.stripeSubscriptionId) return true;
  if (stored.stripeSubscriptionId === incoming.stripeSubscriptionId) return true;
  if (PAID_STATUSES.has(incoming.status)) return true;
  return !PAID_STATUSES.has(stored.status ?? "");
}

/** The customer and subscription IDs an event refers to, when it refers to one. */
export function subscriptionIdFromEvent(event: Stripe.Event): string | null {
  switch (event.type) {
    case "checkout.session.completed": {
      const session = event.data.object;
      return session.mode === "subscription" ? idOf(session.subscription) : null;
    }
    case "customer.subscription.created":
    case "customer.subscription.updated":
    case "customer.subscription.deleted":
      return event.data.object.id;
    case "invoice.payment_failed":
    case "invoice.payment_succeeded":
    case "invoice.paid": {
      const invoice = event.data.object;
      return idOf(invoice.parent?.subscription_details?.subscription);
    }
    default:
      return null;
  }
}

export const HANDLED_STRIPE_EVENTS: ReadonlySet<string> = new Set([
  "checkout.session.completed",
  "customer.subscription.created",
  "customer.subscription.updated",
  "customer.subscription.deleted",
  "invoice.payment_failed",
  "invoice.payment_succeeded",
  "invoice.paid",
]);

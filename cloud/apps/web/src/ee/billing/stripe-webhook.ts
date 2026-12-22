import type Stripe from "stripe";

import type { StripeBillingConfig } from "./stripe-config";
import {
  HANDLED_STRIPE_EVENTS,
  mayReplaceStoredSubscription,
  subscriptionIdFromEvent,
  subscriptionState,
} from "./subscription-state";
import {
  applyStripeEvent,
  findOrganizationByStripeCustomer,
  isStripeEventProcessed,
  organizationExists,
  readOrganizationSubscription,
  type OrganizationSubscriptionRow,
} from "./subscription-store";

export type StripeWebhookOutcome = "applied" | "duplicate" | "ignored" | "unmatched" | "recorded";

function organizationIdFromMetadata(
  ...sources: readonly (Stripe.Metadata | null | undefined)[]
): string | null {
  for (const metadata of sources) {
    const id = metadata?.organizationId?.trim();
    if (id) return id;
  }
  return null;
}

/**
 * Which organisation a subscription belongs to. The Stripe customer is the
 * authority: Cloud creates one per organisation before Checkout and stores
 * it. Metadata Cloud set on the Checkout session or subscription is a
 * fallback only for an organisation that has no customer stored yet, so
 * metadata can never move a subscription onto an organisation that already
 * bills through a different customer.
 */
async function resolveOrganization(
  customerId: string,
  metadataOrganizationId: string | null,
): Promise<{ organizationId: string; previous: OrganizationSubscriptionRow | null } | null> {
  const byCustomer = await findOrganizationByStripeCustomer(customerId);
  if (byCustomer) return { organizationId: byCustomer.organizationId, previous: byCustomer };
  if (!metadataOrganizationId || !(await organizationExists(metadataOrganizationId))) return null;
  const stored = await readOrganizationSubscription(metadataOrganizationId);
  if (stored?.stripeCustomerId && stored.stripeCustomerId !== customerId) return null;
  return { organizationId: metadataOrganizationId, previous: stored };
}

/**
 * Applies one verified Stripe event. Every handled event re-reads the
 * subscription from Stripe and stores its current state, so events arriving
 * out of order or twice converge on what Stripe holds now; the event ID is
 * recorded so a redelivery writes nothing and logs no second audit event.
 */
export async function handleStripeEvent(
  event: Stripe.Event,
  stripe: Pick<Stripe, "subscriptions">,
  config: StripeBillingConfig,
): Promise<StripeWebhookOutcome> {
  if (!HANDLED_STRIPE_EVENTS.has(event.type)) return "ignored";
  if (await isStripeEventProcessed(event.id)) return "duplicate";

  const subscriptionId = subscriptionIdFromEvent(event);
  if (!subscriptionId) {
    // A one-off Checkout or an invoice outside a subscription: nothing to sync.
    const written = await applyStripeEvent({
      eventId: event.id,
      eventType: event.type,
      organizationId: null,
      state: null,
      previous: null,
    });
    return written === "duplicate" ? "duplicate" : "recorded";
  }

  const subscription = await stripe.subscriptions.retrieve(subscriptionId);
  const state = subscriptionState(subscription, config);
  const session = event.type === "checkout.session.completed" ? event.data.object : null;
  const resolved = await resolveOrganization(
    state.stripeCustomerId,
    organizationIdFromMetadata(subscription.metadata, session?.metadata) ??
      session?.client_reference_id ??
      null,
  );
  if (!resolved) {
    console.error("stripe webhook: subscription matches no organisation", {
      eventId: event.id,
      eventType: event.type,
      subscriptionId,
    });
    const written = await applyStripeEvent({
      eventId: event.id,
      eventType: event.type,
      organizationId: null,
      state: null,
      previous: null,
    });
    return written === "duplicate" ? "duplicate" : "unmatched";
  }

  const replace = mayReplaceStoredSubscription(resolved.previous, state);
  const written = await applyStripeEvent({
    eventId: event.id,
    eventType: event.type,
    organizationId: resolved.organizationId,
    state: replace ? state : null,
    previous: resolved.previous,
  });
  if (written === "duplicate") return "duplicate";
  return replace ? "applied" : "recorded";
}

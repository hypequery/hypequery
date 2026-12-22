import { eq, sql } from "drizzle-orm";

import { db } from "@/db";
import {
  auditEvents,
  organization,
  organizationSubscriptions,
  stripeWebhookEvents,
} from "@/db/schema";
import { SYSTEM_ACTOR } from "@/lib/audit/events";
import { atomically, auditEventValues } from "@/lib/audit/store";

import { TRIAL_DAYS } from "@/lib/billing/plan-catalog";
import type { SubscriptionState } from "./subscription-state";

export type OrganizationSubscriptionRow = typeof organizationSubscriptions.$inferSelect;

export async function readOrganizationSubscription(
  organizationId: string,
): Promise<OrganizationSubscriptionRow | null> {
  const [row] = await db
    .select()
    .from(organizationSubscriptions)
    .where(eq(organizationSubscriptions.organizationId, organizationId))
    .limit(1);
  return row ?? null;
}

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * $-08: starts a new organisation's trial, `TRIAL_DAYS` from `now`, as its
 * `organization_subscription` row on `beta`. An organisation that already has
 * a row keeps it. Resolves to the trial's end as stored, or null when the
 * organisation has none.
 */
export async function startOrganizationTrial(
  organizationId: string,
  now: Date = new Date(),
): Promise<Date | null> {
  const trialEndsAt = new Date(now.getTime() + TRIAL_DAYS * DAY_MS);
  const [created] = await db
    .insert(organizationSubscriptions)
    .values({ organizationId, plan: "beta", trialEndsAt })
    .onConflictDoNothing({ target: organizationSubscriptions.organizationId })
    .returning({ trialEndsAt: organizationSubscriptions.trialEndsAt });
  if (created) return created.trialEndsAt;
  return (await readOrganizationSubscription(organizationId))?.trialEndsAt ?? null;
}

/**
 * Stores the organisation's Stripe customer, keeping one already stored: two
 * Admins starting Checkout at once both get the first customer saved.
 * Resolves to the customer the organisation now has.
 */
export async function saveStripeCustomer(
  organizationId: string,
  stripeCustomerId: string,
): Promise<string> {
  const [row] = await db
    .insert(organizationSubscriptions)
    .values({ organizationId, stripeCustomerId })
    .onConflictDoUpdate({
      target: organizationSubscriptions.organizationId,
      set: {
        stripeCustomerId: sql`COALESCE(${organizationSubscriptions.stripeCustomerId}, excluded.stripe_customer_id)`,
        updatedAt: sql`now()`,
      },
    })
    .returning({ stripeCustomerId: organizationSubscriptions.stripeCustomerId });
  return row?.stripeCustomerId ?? stripeCustomerId;
}

export async function findOrganizationByStripeCustomer(
  stripeCustomerId: string,
): Promise<OrganizationSubscriptionRow | null> {
  const [row] = await db
    .select()
    .from(organizationSubscriptions)
    .where(eq(organizationSubscriptions.stripeCustomerId, stripeCustomerId))
    .limit(1);
  return row ?? null;
}

export async function organizationExists(organizationId: string): Promise<boolean> {
  const [row] = await db
    .select({ id: organization.id })
    .from(organization)
    .where(eq(organization.id, organizationId))
    .limit(1);
  return Boolean(row);
}

export async function isStripeEventProcessed(eventId: string): Promise<boolean> {
  const [row] = await db
    .select({ id: stripeWebhookEvents.id })
    .from(stripeWebhookEvents)
    .where(eq(stripeWebhookEvents.id, eventId))
    .limit(1);
  return Boolean(row);
}

export type StripeEventWrite = {
  readonly eventId: string;
  readonly eventType: string;
  readonly organizationId: string | null;
  /** The subscription to store, or `null` to record the event only. */
  readonly state: SubscriptionState | null;
  /** The row before this event, for the audit log. */
  readonly previous: OrganizationSubscriptionRow | null;
};

function isUniqueViolation(error: unknown): boolean {
  for (let current: unknown = error; current; current = (current as { cause?: unknown }).cause) {
    if ((current as { code?: unknown }).code === "23505") return true;
  }
  return false;
}

/**
 * Records the event and applies its subscription state in one atomic write,
 * with `billing.*` audit events. Resolves to `duplicate` when the event was
 * already recorded (a concurrent redelivery), so the caller can answer 200
 * without changing anything.
 */
export async function applyStripeEvent(input: StripeEventWrite): Promise<"applied" | "duplicate"> {
  const { state, previous, organizationId } = input;
  const audits =
    state && organizationId ? subscriptionAuditEvents(organizationId, previous, state) : [];
  try {
    await atomically((executor) => {
      const recordEvent = executor.insert(stripeWebhookEvents).values({
        id: input.eventId,
        type: input.eventType,
        organizationId,
      });
      if (!state || !organizationId) return [recordEvent];
      const values = {
        organizationId,
        plan: state.plan,
        stripeCustomerId: state.stripeCustomerId,
        stripeSubscriptionId: state.stripeSubscriptionId,
        stripePriceId: state.stripePriceId,
        billingInterval: state.billingInterval,
        status: state.status,
        cancelAtPeriodEnd: state.cancelAtPeriodEnd,
        currentPeriodEnd: state.currentPeriodEnd,
        pastDueSince: state.status === "past_due" ? new Date() : null,
        updatedAt: new Date(),
      };
      const upsert = executor
        .insert(organizationSubscriptions)
        .values(values)
        .onConflictDoUpdate({
          target: organizationSubscriptions.organizationId,
          set: {
            plan: values.plan,
            stripeCustomerId: values.stripeCustomerId,
            stripeSubscriptionId: values.stripeSubscriptionId,
            stripePriceId: values.stripePriceId,
            billingInterval: values.billingInterval,
            status: values.status,
            cancelAtPeriodEnd: values.cancelAtPeriodEnd,
            currentPeriodEnd: values.currentPeriodEnd,
            // The grace period runs from the first failure, not the latest retry.
            pastDueSince: sql`CASE WHEN excluded.status = 'past_due'
              THEN COALESCE(${organizationSubscriptions.pastDueSince}, excluded.past_due_since)
              ELSE NULL END`,
            updatedAt: values.updatedAt,
          },
        });
      return [
        recordEvent,
        upsert,
        ...audits.map((event) => executor.insert(auditEvents).values(event)),
      ];
    });
    return "applied";
  } catch (error) {
    if (isUniqueViolation(error) && (await isStripeEventProcessed(input.eventId))) {
      return "duplicate";
    }
    throw error;
  }
}

/** `billing.plan_changed` when the plan moves, `billing.subscription_changed` when its terms do. */
export function subscriptionAuditEvents(
  organizationId: string,
  previous: OrganizationSubscriptionRow | null,
  state: SubscriptionState,
) {
  const events = [];
  const previousPlan = previous?.plan ?? "beta";
  if (previousPlan !== state.plan) {
    events.push(
      auditEventValues({
        organizationId,
        actor: SYSTEM_ACTOR,
        action: "billing.plan_changed",
        targetType: "subscription",
        targetId: state.stripeSubscriptionId,
        metadata: { previousPlan, plan: state.plan, status: state.status },
      }),
    );
  }
  const termsChanged =
    previous?.stripeSubscriptionId !== state.stripeSubscriptionId ||
    previous?.status !== state.status ||
    previous?.billingInterval !== state.billingInterval ||
    previous?.cancelAtPeriodEnd !== state.cancelAtPeriodEnd;
  if (termsChanged) {
    events.push(
      auditEventValues({
        organizationId,
        actor: SYSTEM_ACTOR,
        action: "billing.subscription_changed",
        targetType: "subscription",
        targetId: state.stripeSubscriptionId,
        metadata: {
          previousStatus: previous?.status ?? null,
          status: state.status,
          plan: state.plan,
          interval: state.billingInterval,
          cancelAtPeriodEnd: state.cancelAtPeriodEnd,
        },
      }),
    );
  }
  return events;
}

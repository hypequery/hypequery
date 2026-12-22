import { and, eq, inArray, like } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

/**
 * An organisation's plan and Stripe subscription, read back from a
 * migrated Postgres. Each organisation sees only its own subscription, and a
 * Stripe event is applied once.
 */

import { db } from "@/db";
import { auditEvents, organizationSubscriptions, stripeWebhookEvents } from "@/db/schema";
import { readOrganizationPlan } from "@/lib/billing/organization-plan";
import { PLAN_CATALOG } from "@/lib/billing/plan-catalog";
import type { SubscriptionState } from "@/ee/billing/subscription-state";
import {
  applyStripeEvent,
  findOrganizationByStripeCustomer,
  readOrganizationSubscription,
  saveStripeCustomer,
} from "@/ee/billing/subscription-store";
import { purgeIsolationRows, seedOrganisation, type SeededOrganisation } from "./fixtures";

let acme: SeededOrganisation;
let globex: SeededOrganisation;
const suffix = crypto.randomUUID().slice(0, 8);
const EVENT_PREFIX = `evt_iso_${suffix}_`;

function state(overrides: Partial<SubscriptionState> = {}): SubscriptionState {
  return {
    plan: "starter",
    stripeCustomerId: `cus_acme_${suffix}`,
    stripeSubscriptionId: `sub_acme_${suffix}`,
    stripePriceId: "price_build_month",
    billingInterval: "month",
    status: "active",
    cancelAtPeriodEnd: false,
    currentPeriodEnd: new Date("2026-12-14T00:00:00Z"),
    ...overrides,
  };
}

async function apply(id: string, next: SubscriptionState, organizationId = acme.organizationId) {
  return applyStripeEvent({
    eventId: `${EVENT_PREFIX}${id}`,
    eventType: "customer.subscription.updated",
    organizationId,
    state: next,
    previous: await readOrganizationSubscription(organizationId),
  });
}

async function cleanUp() {
  if (!acme) return;
  const ids = [acme.organizationId, globex.organizationId];
  await db.delete(stripeWebhookEvents).where(like(stripeWebhookEvents.id, `${EVENT_PREFIX}%`));
  await db.delete(auditEvents).where(inArray(auditEvents.organizationId, ids));
  await db
    .delete(organizationSubscriptions)
    .where(inArray(organizationSubscriptions.organizationId, ids));
}

beforeAll(async () => {
  await purgeIsolationRows();
  acme = await seedOrganisation("plan-acme");
  globex = await seedOrganisation("plan-globex");
});

afterAll(async () => {
  await cleanUp();
  await purgeIsolationRows();
});

describe("organization plan", () => {
  it("stores Starter and Pro by hand, and reads each organisation's own plan", async () => {
    await db
      .insert(organizationSubscriptions)
      .values({ organizationId: acme.organizationId, plan: "starter" });
    expect(await readOrganizationPlan(acme.organizationId)).toEqual({
      plan: "starter",
      tier: "cloud:starter",
      allowances: PLAN_CATALOG.starter,
      trialEndsAt: null,
    });

    await db
      .update(organizationSubscriptions)
      .set({ plan: "pro" })
      .where(eq(organizationSubscriptions.organizationId, acme.organizationId));
    expect((await readOrganizationPlan(acme.organizationId)).plan).toBe("pro");

    // Another organisation without an assignment stays on the private beta.
    expect(await readOrganizationPlan(globex.organizationId)).toEqual({
      plan: "beta",
      tier: "cloud:beta",
      allowances: PLAN_CATALOG.beta,
      trialEndsAt: null,
    });
    await db
      .delete(organizationSubscriptions)
      .where(eq(organizationSubscriptions.organizationId, acme.organizationId));
  });

  it("refuses a plan the catalog doesn't define", async () => {
    await expect(
      db.insert(organizationSubscriptions).values({
        organizationId: globex.organizationId,
        plan: "free" as never,
      }),
    ).rejects.toThrow();
  });
});

describe("organization subscription", () => {
  it("keeps the first Stripe customer saved, and one customer per organisation", async () => {
    expect(await saveStripeCustomer(acme.organizationId, `cus_acme_${suffix}`)).toBe(
      `cus_acme_${suffix}`,
    );
    expect(await saveStripeCustomer(acme.organizationId, `cus_late_${suffix}`)).toBe(
      `cus_acme_${suffix}`,
    );
    await expect(saveStripeCustomer(globex.organizationId, `cus_acme_${suffix}`)).rejects.toThrow();
    expect((await findOrganizationByStripeCustomer(`cus_acme_${suffix}`))?.organizationId).toBe(
      acme.organizationId,
    );
  });

  it("follows the subscription through its lifecycle, without touching another organisation", async () => {
    expect(await apply("created", state())).toBe("applied");
    expect((await readOrganizationPlan(acme.organizationId)).plan).toBe("starter");

    expect(
      await apply(
        "upgrade",
        state({ plan: "pro", stripePriceId: "price_scale_year", billingInterval: "year" }),
      ),
    ).toBe("applied");
    expect((await readOrganizationPlan(acme.organizationId)).plan).toBe("pro");

    // Payment fails twice: the grace period runs from the first failure.
    await apply("failed-1", state({ plan: "pro", status: "past_due" }));
    const first = (await readOrganizationSubscription(acme.organizationId))?.pastDueSince;
    expect(first).toBeInstanceOf(Date);
    await apply("failed-2", state({ plan: "pro", status: "past_due" }));
    expect((await readOrganizationSubscription(acme.organizationId))?.pastDueSince).toEqual(first);
    expect((await readOrganizationPlan(acme.organizationId)).plan).toBe("pro");
    const afterGrace = new Date(first!.getTime() + 15 * 24 * 60 * 60 * 1000);
    expect((await readOrganizationPlan(acme.organizationId, afterGrace)).plan).toBe("beta");

    await apply("paid", state({ plan: "pro" }));
    expect((await readOrganizationSubscription(acme.organizationId))?.pastDueSince).toBeNull();

    await apply("deleted", state({ plan: "beta", status: "canceled" }));
    expect((await readOrganizationPlan(acme.organizationId)).plan).toBe("beta");

    expect(await readOrganizationSubscription(globex.organizationId)).toBeNull();
    expect((await readOrganizationPlan(globex.organizationId)).plan).toBe("beta");

    const audit = await db
      .select({ action: auditEvents.action, organizationId: auditEvents.organizationId })
      .from(auditEvents)
      .where(
        and(
          inArray(auditEvents.organizationId, [acme.organizationId, globex.organizationId]),
          eq(auditEvents.action, "billing.plan_changed"),
        ),
      );
    // beta → starter → pro → beta, all on Acme.
    expect(audit).toHaveLength(3);
    expect(new Set(audit.map((row) => row.organizationId))).toEqual(new Set([acme.organizationId]));
  });

  it("applies a redelivered event once, with one audit event", async () => {
    const before = await db
      .select({ id: auditEvents.id })
      .from(auditEvents)
      .where(eq(auditEvents.organizationId, acme.organizationId));
    expect(await apply("again", state())).toBe("applied");
    expect(await apply("again", state({ plan: "pro" }))).toBe("duplicate");
    expect((await readOrganizationSubscription(acme.organizationId))?.plan).toBe("starter");
    const after = await db
      .select({ id: auditEvents.id })
      .from(auditEvents)
      .where(eq(auditEvents.organizationId, acme.organizationId));
    expect(after.length - before.length).toBe(2); // plan_changed + subscription_changed
  });

  it("won't let a second organisation claim a subscription another one holds", async () => {
    await expect(
      apply("steal", state({ stripeCustomerId: `cus_globex_${suffix}` }), globex.organizationId),
    ).rejects.toThrow();
    // The failed write recorded nothing, so the event can be retried.
    const [row] = await db
      .select({ id: stripeWebhookEvents.id })
      .from(stripeWebhookEvents)
      .where(eq(stripeWebhookEvents.id, `${EVENT_PREFIX}steal`));
    expect(row).toBeUndefined();
    expect(await readOrganizationSubscription(globex.organizationId)).toBeNull();
  });
});

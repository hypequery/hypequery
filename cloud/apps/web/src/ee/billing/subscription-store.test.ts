import { describe, expect, it, vi } from "vitest";

vi.mock("@/db", () => ({ db: {}, databaseDriver: "node-postgres" }));

import { subscriptionAuditEvents, type OrganizationSubscriptionRow } from "./subscription-store";
import type { SubscriptionState } from "./subscription-state";

const STATE: SubscriptionState = {
  plan: "pro",
  stripeCustomerId: "cus_a",
  stripeSubscriptionId: "sub_a",
  stripePriceId: "price_scale_month",
  billingInterval: "month",
  status: "active",
  cancelAtPeriodEnd: false,
  currentPeriodEnd: null,
};

function stored(overrides: Partial<OrganizationSubscriptionRow>): OrganizationSubscriptionRow {
  return {
    organizationId: "org_a",
    plan: "pro",
    stripeCustomerId: "cus_a",
    stripeSubscriptionId: "sub_a",
    stripePriceId: "price_scale_month",
    billingInterval: "month",
    status: "active",
    cancelAtPeriodEnd: false,
    currentPeriodEnd: null,
    pastDueSince: null,
    trialEndsAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  };
}

describe("billing audit events", () => {
  it("records a plan change and the new subscription from beta", () => {
    const events = subscriptionAuditEvents("org_a", null, STATE);
    expect(events.map((e) => e.action)).toEqual([
      "billing.plan_changed",
      "billing.subscription_changed",
    ]);
    expect(events[0]).toMatchObject({
      organizationId: "org_a",
      actorType: "system",
      targetType: "subscription",
      targetId: "sub_a",
      metadata: { previousPlan: "beta", plan: "pro", status: "active" },
    });
  });

  it("records only the terms when the plan stays (a scheduled cancellation)", () => {
    const events = subscriptionAuditEvents("org_a", stored({}), {
      ...STATE,
      cancelAtPeriodEnd: true,
    });
    expect(events.map((e) => e.action)).toEqual(["billing.subscription_changed"]);
    expect(events[0]!.metadata).toMatchObject({ cancelAtPeriodEnd: true });
  });

  it("records nothing when nothing changed", () => {
    expect(subscriptionAuditEvents("org_a", stored({}), STATE)).toEqual([]);
  });
});

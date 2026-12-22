import { describe, expect, it } from "vitest";

import { invoiceFor, TEST_CONFIG, testEvent, testSubscription } from "./stripe-fixtures";
import {
  effectivePlan,
  mayReplaceStoredSubscription,
  PAST_DUE_GRACE_DAYS,
  subscriptionIdFromEvent,
  subscriptionState,
  UnknownStripePriceError,
} from "./subscription-state";

const DAY = 24 * 60 * 60 * 1000;
const NOW = new Date("2026-11-14T12:00:00Z");

describe("subscriptionState", () => {
  it("grants the plan and interval the price sells", () => {
    expect(
      subscriptionState(testSubscription({ priceId: "price_scale_year" }), TEST_CONFIG),
    ).toEqual({
      plan: "pro",
      stripeCustomerId: "cus_1",
      stripeSubscriptionId: "sub_1",
      stripePriceId: "price_scale_year",
      billingInterval: "year",
      status: "active",
      cancelAtPeriodEnd: false,
      currentPeriodEnd: new Date(1_800_000_000 * 1000),
    });
  });

  it("keeps the plan while past due and through a scheduled cancellation", () => {
    expect(subscriptionState(testSubscription({ status: "past_due" }), TEST_CONFIG).plan).toBe(
      "starter",
    );
    expect(
      subscriptionState(testSubscription({ cancelAtPeriodEnd: true }), TEST_CONFIG),
    ).toMatchObject({ plan: "starter", cancelAtPeriodEnd: true });
  });

  it.each(["canceled", "unpaid", "incomplete", "incomplete_expired", "paused"] as const)(
    "returns a %s subscription to beta",
    (status) => {
      expect(subscriptionState(testSubscription({ status }), TEST_CONFIG).plan).toBe("beta");
    },
  );

  it("refuses to guess the plan of a paying subscription on an unknown price", () => {
    expect(() =>
      subscriptionState(testSubscription({ priceId: "price_enterprise" }), TEST_CONFIG),
    ).toThrow(UnknownStripePriceError);
    // An ended one is beta whatever its price.
    expect(
      subscriptionState(
        testSubscription({ priceId: "price_enterprise", status: "canceled" }),
        TEST_CONFIG,
      ).plan,
    ).toBe("beta");
  });
});

describe("effectivePlan", () => {
  const paid = { plan: "pro", stripeSubscriptionId: "sub_1", pastDueSince: null };

  it("is beta without a row", () => {
    expect(effectivePlan(null, NOW)).toBe("beta");
  });

  it("honours a plan assigned by hand, with no subscription", () => {
    expect(
      effectivePlan(
        { plan: "pro", stripeSubscriptionId: null, status: null, pastDueSince: null },
        NOW,
      ),
    ).toBe("pro");
  });

  it("grants an active or trialing subscription its plan", () => {
    expect(effectivePlan({ ...paid, status: "active" }, NOW)).toBe("pro");
    expect(effectivePlan({ ...paid, status: "trialing" }, NOW)).toBe("pro");
  });

  it("keeps a past-due plan for the grace period, then returns to beta", () => {
    const within = new Date(NOW.getTime() - (PAST_DUE_GRACE_DAYS * DAY - 1000));
    const after = new Date(NOW.getTime() - (PAST_DUE_GRACE_DAYS * DAY + 1000));
    expect(effectivePlan({ ...paid, status: "past_due", pastDueSince: within }, NOW)).toBe("pro");
    expect(effectivePlan({ ...paid, status: "past_due", pastDueSince: after }, NOW)).toBe("beta");
  });

  it("is beta for an ended subscription, or a plan the catalog doesn't know", () => {
    expect(effectivePlan({ ...paid, status: "canceled" }, NOW)).toBe("beta");
    expect(effectivePlan({ ...paid, status: "unpaid" }, NOW)).toBe("beta");
    expect(effectivePlan({ ...paid, plan: "free", status: "active" }, NOW)).toBe("beta");
  });
});

describe("mayReplaceStoredSubscription", () => {
  it("lets the stored subscription, or a paying one, through", () => {
    expect(
      mayReplaceStoredSubscription(null, { stripeSubscriptionId: "sub_1", status: "active" }),
    ).toBe(true);
    expect(
      mayReplaceStoredSubscription(
        { stripeSubscriptionId: "sub_1", status: "active" },
        { stripeSubscriptionId: "sub_1", status: "canceled" },
      ),
    ).toBe(true);
    expect(
      mayReplaceStoredSubscription(
        { stripeSubscriptionId: "sub_1", status: "canceled" },
        { stripeSubscriptionId: "sub_2", status: "active" },
      ),
    ).toBe(true);
  });

  it("won't let a stray subscription ending demote a paying organisation", () => {
    expect(
      mayReplaceStoredSubscription(
        { stripeSubscriptionId: "sub_1", status: "active" },
        { stripeSubscriptionId: "sub_2", status: "canceled" },
      ),
    ).toBe(false);
  });
});

describe("subscriptionIdFromEvent", () => {
  it("finds the subscription in each handled event", () => {
    expect(
      subscriptionIdFromEvent(
        testEvent("checkout.session.completed", { mode: "subscription", subscription: "sub_9" }),
      ),
    ).toBe("sub_9");
    expect(
      subscriptionIdFromEvent(
        testEvent("checkout.session.completed", { mode: "payment", subscription: null }),
      ),
    ).toBeNull();
    expect(
      subscriptionIdFromEvent(testEvent("customer.subscription.deleted", { id: "sub_3" })),
    ).toBe("sub_3");
    expect(subscriptionIdFromEvent(testEvent("invoice.payment_failed", invoiceFor("sub_4")))).toBe(
      "sub_4",
    );
    expect(
      subscriptionIdFromEvent(testEvent("invoice.payment_succeeded", { id: "in_2", parent: null })),
    ).toBeNull();
  });
});

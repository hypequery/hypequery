import Stripe from "stripe";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  invoiceFor,
  TEST_CONFIG,
  TEST_WEBHOOK_SECRET,
  testEvent,
  testSubscription,
} from "@/ee/billing/stripe-fixtures";
import type {
  OrganizationSubscriptionRow,
  StripeEventWrite,
} from "@/ee/billing/subscription-store";

/**
 * The billing webhook: real signature verification (signed with
 * `generateTestHeaderString`), Stripe's subscription lookup mocked, and the
 * store replaced by an in-memory table so each lifecycle step can be read
 * back. The database write itself is covered by the isolation suite.
 */

const stripe = new Stripe("sk_test_fixture");
const retrieve = vi.fn();
(stripe as unknown as { subscriptions: { retrieve: typeof retrieve } }).subscriptions = {
  retrieve,
};

const state = vi.hoisted(() => ({
  billing: null as unknown,
  rows: new Map<string, OrganizationSubscriptionRow>(),
  events: new Set<string>(),
  writes: [] as StripeEventWrite[],
  organizations: new Set<string>(),
}));

vi.mock("@/ee/billing/stripe-client", () => ({ stripeBilling: () => state.billing }));

vi.mock("@/ee/billing/subscription-store", () => {
  return {
    readOrganizationSubscription: async (id: string) => state.rows.get(id) ?? null,
    findOrganizationByStripeCustomer: async (customer: string) =>
      [...state.rows.values()].find((row) => row.stripeCustomerId === customer) ?? null,
    organizationExists: async (id: string) => state.organizations.has(id),
    isStripeEventProcessed: async (id: string) => state.events.has(id),
    applyStripeEvent: async (write: StripeEventWrite) => {
      if (state.events.has(write.eventId)) return "duplicate";
      state.events.add(write.eventId);
      state.writes.push(write);
      if (write.state && write.organizationId) {
        const previous = state.rows.get(write.organizationId);
        const pastDue = write.state.status === "past_due";
        state.rows.set(write.organizationId, {
          organizationId: write.organizationId,
          createdAt: previous?.createdAt ?? new Date(),
          trialEndsAt: previous?.trialEndsAt ?? null,
          updatedAt: new Date(),
          ...write.state,
          pastDueSince: pastDue ? (previous?.pastDueSince ?? new Date()) : null,
        });
      }
      return "applied";
    },
  };
});

import { readOrganizationSubscription } from "@/ee/billing/subscription-store";
import { effectivePlan } from "@/ee/billing/subscription-state";
import { POST } from "./route";

function signedRequest(event: Stripe.Event, secret = TEST_WEBHOOK_SECRET) {
  const payload = JSON.stringify(event);
  const signature = stripe.webhooks.generateTestHeaderString({ payload, secret });
  return new Request("https://cloud.hypequery.com/api/billing/webhook", {
    method: "POST",
    headers: { "stripe-signature": signature, "content-type": "application/json" },
    body: payload,
  });
}

async function deliver(event: Stripe.Event) {
  const response = await POST(signedRequest(event));
  return { status: response.status, body: await response.json() };
}

function seedCustomer(organizationId: string, customer: string) {
  state.organizations.add(organizationId);
  state.rows.set(organizationId, {
    organizationId,
    plan: "beta",
    stripeCustomerId: customer,
    stripeSubscriptionId: null,
    stripePriceId: null,
    trialEndsAt: null,
    billingInterval: null,
    status: null,
    cancelAtPeriodEnd: false,
    currentPeriodEnd: null,
    pastDueSince: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  });
}

async function planOf(organizationId: string) {
  return effectivePlan(await readOrganizationSubscription(organizationId));
}

beforeEach(() => {
  state.billing = { config: TEST_CONFIG, stripe };
  state.rows.clear();
  state.events.clear();
  state.writes.length = 0;
  state.organizations.clear();
  retrieve.mockReset();
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("stripe webhook route", () => {
  it("is off when billing or the webhook secret isn't configured", async () => {
    state.billing = null;
    const event = testEvent("customer.subscription.updated", { id: "sub_1" });
    expect((await POST(signedRequest(event))).status).toBe(404);

    state.billing = { config: { ...TEST_CONFIG, webhookSecret: null }, stripe };
    expect((await POST(signedRequest(event))).status).toBe(404);
  });

  it("refuses a missing or wrong signature before reading anything", async () => {
    const event = testEvent("customer.subscription.updated", { id: "sub_1" });
    expect((await POST(signedRequest(event, "whsec_someone_else"))).status).toBe(400);
    const unsigned = new Request("https://cloud.hypequery.com/api/billing/webhook", {
      method: "POST",
      body: JSON.stringify(event),
    });
    expect((await POST(unsigned)).status).toBe(400);
    // A body altered after signing fails too.
    const request = signedRequest(event);
    const tampered = new Request(request.url, {
      method: "POST",
      headers: request.headers,
      body: JSON.stringify({ ...event, id: "evt_other" }),
    });
    expect((await POST(tampered)).status).toBe(400);
    expect(retrieve).not.toHaveBeenCalled();
    expect(state.writes).toHaveLength(0);
  });

  it("refuses a body over the limit without reading it all", async () => {
    let sent = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        sent += 1;
        controller.enqueue(new Uint8Array(256 * 1024));
      },
    });
    const response = await POST(
      new Request("https://cloud.hypequery.com/api/billing/webhook", {
        method: "POST",
        headers: { "stripe-signature": "t=1,v1=unchecked" },
        body,
        duplex: "half",
      } as RequestInit),
    );
    expect(response.status).toBe(413);
    expect(sent).toBeLessThan(10);
  });

  it("handles checkout, upgrade, downgrade, cancellation and failed payment", async () => {
    seedCustomer("org_a", "cus_a");

    // Checkout completes: Build, monthly.
    retrieve.mockResolvedValue(testSubscription({ id: "sub_a", customer: "cus_a" }));
    expect(
      await deliver(
        testEvent("checkout.session.completed", {
          mode: "subscription",
          subscription: "sub_a",
          client_reference_id: "org_a",
          metadata: { organizationId: "org_a" },
        }),
      ),
    ).toEqual({ status: 200, body: { received: true, outcome: "applied" } });
    expect(retrieve).toHaveBeenCalledWith("sub_a");
    expect(await readOrganizationSubscription("org_a")).toMatchObject({
      plan: "starter",
      billingInterval: "month",
      status: "active",
      stripeSubscriptionId: "sub_a",
    });
    expect(await planOf("org_a")).toBe("starter");
    expect(state.writes.at(-1)?.previous?.plan).toBe("beta");

    // Upgrade to Scale, annual, in the portal.
    retrieve.mockResolvedValue(
      testSubscription({ id: "sub_a", customer: "cus_a", priceId: "price_scale_year" }),
    );
    await deliver(testEvent("customer.subscription.updated", { id: "sub_a" }));
    expect(await readOrganizationSubscription("org_a")).toMatchObject({
      plan: "pro",
      billingInterval: "year",
    });

    // Downgrade back to Build.
    retrieve.mockResolvedValue(testSubscription({ id: "sub_a", customer: "cus_a" }));
    await deliver(testEvent("customer.subscription.updated", { id: "sub_a" }));
    expect(await planOf("org_a")).toBe("starter");

    // A renewal fails: past due keeps the plan, from the first failure.
    retrieve.mockResolvedValue(
      testSubscription({ id: "sub_a", customer: "cus_a", status: "past_due" }),
    );
    await deliver(testEvent("invoice.payment_failed", invoiceFor("sub_a", "cus_a")));
    const firstFailure = (await readOrganizationSubscription("org_a"))?.pastDueSince;
    expect(firstFailure).toBeInstanceOf(Date);
    expect(await planOf("org_a")).toBe("starter");
    await deliver(testEvent("invoice.payment_failed", invoiceFor("sub_a", "cus_a")));
    expect((await readOrganizationSubscription("org_a"))?.pastDueSince).toBe(firstFailure);

    // The retry succeeds: active again, grace cleared.
    retrieve.mockResolvedValue(testSubscription({ id: "sub_a", customer: "cus_a" }));
    await deliver(testEvent("invoice.payment_succeeded", invoiceFor("sub_a", "cus_a")));
    expect(await readOrganizationSubscription("org_a")).toMatchObject({
      status: "active",
      pastDueSince: null,
    });

    // Cancel at period end: the plan stays until the period ends.
    retrieve.mockResolvedValue(
      testSubscription({ id: "sub_a", customer: "cus_a", cancelAtPeriodEnd: true }),
    );
    await deliver(testEvent("customer.subscription.updated", { id: "sub_a" }));
    expect(await readOrganizationSubscription("org_a")).toMatchObject({
      plan: "starter",
      cancelAtPeriodEnd: true,
    });

    // The subscription ends: back to beta.
    retrieve.mockResolvedValue(
      testSubscription({ id: "sub_a", customer: "cus_a", status: "canceled" }),
    );
    await deliver(testEvent("customer.subscription.deleted", { id: "sub_a" }));
    expect(await readOrganizationSubscription("org_a")).toMatchObject({
      plan: "beta",
      status: "canceled",
    });
    expect(await planOf("org_a")).toBe("beta");
  });

  it("returns an organisation whose retries run out to beta", async () => {
    seedCustomer("org_a", "cus_a");
    retrieve.mockResolvedValue(
      testSubscription({ id: "sub_a", customer: "cus_a", status: "unpaid" }),
    );
    await deliver(testEvent("invoice.payment_failed", invoiceFor("sub_a", "cus_a")));
    expect(await planOf("org_a")).toBe("beta");
  });

  it("applies a redelivered event once", async () => {
    seedCustomer("org_a", "cus_a");
    retrieve.mockResolvedValue(testSubscription({ id: "sub_a", customer: "cus_a" }));
    const event = testEvent("customer.subscription.created", { id: "sub_a" }, "evt_same");
    expect((await deliver(event)).body.outcome).toBe("applied");
    expect((await deliver(event)).body.outcome).toBe("duplicate");
    expect(state.writes).toHaveLength(1);
    expect(retrieve).toHaveBeenCalledTimes(1);
  });

  it("acknowledges events it doesn't handle without touching Stripe", async () => {
    expect((await deliver(testEvent("customer.created", { id: "cus_x" }))).body.outcome).toBe(
      "ignored",
    );
    expect(retrieve).not.toHaveBeenCalled();
  });

  it("answers 500 for a paying subscription on an unconfigured price, so Stripe retries", async () => {
    seedCustomer("org_a", "cus_a");
    retrieve.mockResolvedValue(
      testSubscription({ id: "sub_a", customer: "cus_a", priceId: "price_unknown" }),
    );
    const { status } = await deliver(testEvent("customer.subscription.updated", { id: "sub_a" }));
    expect(status).toBe(500);
    expect(state.writes).toHaveLength(0);
  });

  it("records a subscription that matches no organisation, and changes nothing", async () => {
    retrieve.mockResolvedValue(testSubscription({ id: "sub_x", customer: "cus_unknown" }));
    const { status, body } = await deliver(
      testEvent("customer.subscription.updated", { id: "sub_x" }),
    );
    expect(status).toBe(200);
    expect(body.outcome).toBe("unmatched");
    expect(state.rows.size).toBe(0);
  });

  it("never lets metadata move a subscription onto another organisation's account", async () => {
    seedCustomer("org_a", "cus_a");
    seedCustomer("org_b", "cus_b");
    // A subscription on org_b's customer that claims org_a in its metadata.
    retrieve.mockResolvedValue(
      testSubscription({ id: "sub_b", customer: "cus_b", metadata: { organizationId: "org_a" } }),
    );
    await deliver(testEvent("customer.subscription.created", { id: "sub_b" }));
    expect(state.rows.get("org_a")?.plan).toBe("beta");
    expect(state.rows.get("org_b")?.plan).toBe("starter");

    // An unknown customer claiming org_a, which already has its own, is refused.
    retrieve.mockResolvedValue(
      testSubscription({ id: "sub_c", customer: "cus_c", metadata: { organizationId: "org_a" } }),
    );
    expect(
      (await deliver(testEvent("customer.subscription.created", { id: "sub_c" }))).body.outcome,
    ).toBe("unmatched");
    expect(state.rows.get("org_a")?.stripeSubscriptionId).toBeNull();
  });

  it("uses the app's own metadata for an organisation with no customer stored yet", async () => {
    state.organizations.add("org_new");
    retrieve.mockResolvedValue(
      testSubscription({ id: "sub_n", customer: "cus_n", metadata: { organizationId: "org_new" } }),
    );
    expect(
      (await deliver(testEvent("customer.subscription.created", { id: "sub_n" }))).body.outcome,
    ).toBe("applied");
    expect(state.rows.get("org_new")).toMatchObject({ plan: "starter", stripeCustomerId: "cus_n" });
  });

  it("won't let a stray duplicate subscription ending demote a paying organisation", async () => {
    seedCustomer("org_a", "cus_a");
    retrieve.mockResolvedValue(testSubscription({ id: "sub_a", customer: "cus_a" }));
    await deliver(testEvent("customer.subscription.created", { id: "sub_a" }));
    retrieve.mockResolvedValue(
      testSubscription({ id: "sub_dup", customer: "cus_a", status: "canceled" }),
    );
    expect(
      (await deliver(testEvent("customer.subscription.deleted", { id: "sub_dup" }))).body.outcome,
    ).toBe("recorded");
    expect(state.rows.get("org_a")).toMatchObject({
      plan: "starter",
      stripeSubscriptionId: "sub_a",
    });
  });
});

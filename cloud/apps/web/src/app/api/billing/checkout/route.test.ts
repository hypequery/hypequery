import Stripe from "stripe";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { TEST_CONFIG } from "@/ee/billing/stripe-fixtures";

const mocks = vi.hoisted(() => ({
  billing: null as unknown,
  context: null as unknown,
  sameOrigin: true,
  stored: null as unknown,
  saveStripeCustomer: vi.fn(),
  customersCreate: vi.fn(),
  sessionsCreate: vi.fn(),
}));

vi.mock("@/lib/http/same-origin", () => ({ isSameOriginRequest: () => mocks.sameOrigin }));
vi.mock("@/lib/organizations/request-context", () => ({
  getOrganizationRequestContext: async () => mocks.context,
}));
vi.mock("@/ee/billing/stripe-client", () => ({ stripeBilling: () => mocks.billing }));
vi.mock("@/ee/billing/subscription-store", () => ({
  readOrganizationSubscription: async () => mocks.stored,
  saveStripeCustomer: mocks.saveStripeCustomer,
}));

import { checkoutIdempotencyKey, POST } from "./route";

function admin(role = "admin") {
  return {
    membership: { role },
    organization: { id: "org_a", name: "Acme" },
    session: { user: { id: "user_a", email: "admin@acme.test" } },
  };
}

function checkout(body: unknown) {
  return POST(
    new Request("https://cloud.hypequery.com/api/billing/checkout", {
      method: "POST",
      headers: { origin: "https://cloud.hypequery.com" },
      body: JSON.stringify(body),
    }),
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.sameOrigin = true;
  mocks.context = admin();
  mocks.stored = null;
  mocks.billing = {
    config: TEST_CONFIG,
    stripe: {
      customers: { create: mocks.customersCreate },
      checkout: { sessions: { create: mocks.sessionsCreate } },
    },
  };
  mocks.customersCreate.mockResolvedValue({ id: "cus_new" });
  mocks.saveStripeCustomer.mockImplementation(async (_org: string, id: string) => id);
  mocks.sessionsCreate.mockResolvedValue({ url: "https://checkout.stripe.test/c/1" });
});

describe("billing checkout route", () => {
  it("is off when billing isn't configured", async () => {
    mocks.billing = null;
    expect((await checkout({ plan: "starter", interval: "month" })).status).toBe(404);
  });

  it("is for Admins only, from the app's own origin", async () => {
    mocks.context = admin("member");
    expect((await checkout({ plan: "starter", interval: "month" })).status).toBe(403);
    mocks.context = admin("analyst");
    expect((await checkout({ plan: "starter", interval: "month" })).status).toBe(403);
    mocks.context = null;
    expect((await checkout({ plan: "starter", interval: "month" })).status).toBe(401);
    mocks.context = admin();
    mocks.sameOrigin = false;
    expect((await checkout({ plan: "starter", interval: "month" })).status).toBe(403);
    expect(mocks.sessionsCreate).not.toHaveBeenCalled();
  });

  it("refuses an unknown plan or interval", async () => {
    expect((await checkout({ plan: "beta", interval: "month" })).status).toBe(400);
    expect((await checkout({ plan: "enterprise", interval: "month" })).status).toBe(400);
    expect((await checkout({ plan: "pro", interval: "week" })).status).toBe(400);
  });

  it("refuses a plan whose price isn't configured", async () => {
    mocks.billing = {
      ...(mocks.billing as object),
      config: { ...TEST_CONFIG, prices: TEST_CONFIG.prices.filter((p) => p.plan !== "pro") },
    };
    expect((await checkout({ plan: "pro", interval: "year" })).status).toBe(400);
  });

  it("creates the organisation's customer once and opens Checkout on the chosen price", async () => {
    const response = await checkout({ plan: "pro", interval: "year" });
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ url: "https://checkout.stripe.test/c/1" });
    expect(mocks.customersCreate).toHaveBeenCalledWith(
      { name: "Acme", email: "admin@acme.test", metadata: { organizationId: "org_a" } },
      { idempotencyKey: "hq-org-customer-org_a" },
    );
    expect(mocks.saveStripeCustomer).toHaveBeenCalledWith("org_a", "cus_new");
    expect(mocks.sessionsCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        mode: "subscription",
        customer: "cus_new",
        client_reference_id: "org_a",
        line_items: [{ price: "price_scale_year", quantity: 1 }],
        subscription_data: { metadata: { organizationId: "org_a" } },
      }),
      { idempotencyKey: checkoutIdempotencyKey("org_a") },
    );
  });

  it("collapses concurrent Checkout attempts onto one organisation key", async () => {
    await checkout({ plan: "starter", interval: "month" });
    await checkout({ plan: "pro", interval: "year" });
    expect(mocks.sessionsCreate).toHaveBeenCalledTimes(2);
    const firstOptions = mocks.sessionsCreate.mock.calls[0]?.[1];
    const secondOptions = mocks.sessionsCreate.mock.calls[1]?.[1];
    expect(firstOptions).toEqual(secondOptions);
    expect(firstOptions).toEqual({ idempotencyKey: checkoutIdempotencyKey("org_a") });
  });

  it("reuses a stored customer, including one a concurrent request saved first", async () => {
    mocks.stored = {
      stripeCustomerId: "cus_old",
      stripeSubscriptionId: null,
      plan: "beta",
      status: null,
    };
    await checkout({ plan: "starter", interval: "month" });
    expect(mocks.customersCreate).not.toHaveBeenCalled();
    expect(mocks.sessionsCreate).toHaveBeenCalledWith(
      expect.objectContaining({ customer: "cus_old" }),
      expect.anything(),
    );

    mocks.stored = null;
    mocks.saveStripeCustomer.mockResolvedValue("cus_first");
    await checkout({ plan: "starter", interval: "month" });
    expect(mocks.sessionsCreate).toHaveBeenLastCalledWith(
      expect.objectContaining({ customer: "cus_first" }),
      expect.anything(),
    );
  });

  it("sends an organisation that already pays to the portal instead", async () => {
    for (const status of ["active", "trialing", "past_due"]) {
      mocks.stored = {
        stripeCustomerId: "cus_a",
        stripeSubscriptionId: "sub_a",
        plan: "starter",
        status,
      };
      expect((await checkout({ plan: "pro", interval: "month" })).status).toBe(409);
    }
    // A canceled subscription can buy again.
    mocks.stored = {
      stripeCustomerId: "cus_a",
      stripeSubscriptionId: "sub_a",
      plan: "beta",
      status: "canceled",
    };
    expect((await checkout({ plan: "pro", interval: "month" })).status).toBe(200);
  });

  it("says a checkout is already open when two choices conflict at Stripe", async () => {
    mocks.sessionsCreate.mockRejectedValue(
      new Stripe.errors.StripeIdempotencyError({ type: "idempotency_error", message: "Keys…" }),
    );
    const response = await checkout({ plan: "pro", interval: "month" });
    expect(response.status).toBe(409);
    expect((await response.json()).error).toContain("A checkout was just started");
  });

  it("logs what Stripe refused and answers 502 without its message", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    mocks.customersCreate.mockRejectedValue(
      new Stripe.errors.StripeAuthenticationError({
        type: "authentication_error",
        message: "Invalid API Key provided",
      }),
    );
    const response = await checkout({ plan: "pro", interval: "month" });
    expect(response.status).toBe(502);
    expect(JSON.stringify(await response.json())).not.toContain("API Key");
    expect(logged).toHaveBeenCalledOnce();
    logged.mockRestore();
  });

  it("leaves a plan assigned by hand alone", async () => {
    mocks.stored = {
      stripeCustomerId: null,
      stripeSubscriptionId: null,
      plan: "pro",
      status: null,
    };
    expect((await checkout({ plan: "starter", interval: "month" })).status).toBe(409);
  });
});

import Stripe from "stripe";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { TEST_CONFIG } from "@/ee/billing/stripe-fixtures";

const mocks = vi.hoisted(() => ({
  billing: null as unknown,
  context: null as unknown,
  stored: null as unknown,
  portalCreate: vi.fn(),
}));

vi.mock("@/lib/http/same-origin", () => ({ isSameOriginRequest: () => true }));
vi.mock("@/lib/organizations/request-context", () => ({
  getOrganizationRequestContext: async () => mocks.context,
}));
vi.mock("@/ee/billing/stripe-client", () => ({ stripeBilling: () => mocks.billing }));
vi.mock("@/ee/billing/subscription-store", () => ({
  readOrganizationSubscription: async () => mocks.stored,
}));

import { POST } from "./route";

function context(role: string) {
  return {
    membership: { role },
    organization: { id: "org_a", name: "Acme" },
    session: { user: {} },
  };
}

const portal = () =>
  POST(new Request("https://cloud.hypequery.com/api/billing/portal", { method: "POST" }));

beforeEach(() => {
  vi.clearAllMocks();
  mocks.context = context("owner");
  mocks.stored = { stripeCustomerId: "cus_a" };
  mocks.billing = {
    config: TEST_CONFIG,
    stripe: { billingPortal: { sessions: { create: mocks.portalCreate } } },
  };
  mocks.portalCreate.mockResolvedValue({ url: "https://billing.stripe.test/p/1" });
});

describe("billing portal route", () => {
  it("opens the portal for the organisation's own customer", async () => {
    const response = await portal();
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ url: "https://billing.stripe.test/p/1" });
    expect(mocks.portalCreate).toHaveBeenCalledWith(expect.objectContaining({ customer: "cus_a" }));
  });

  it("is for Admins only, and off without billing", async () => {
    mocks.context = context("member");
    expect((await portal()).status).toBe(403);
    mocks.context = context("admin");
    mocks.billing = null;
    expect((await portal()).status).toBe(404);
    expect(mocks.portalCreate).not.toHaveBeenCalled();
  });

  it("answers 502 when Stripe refuses", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    mocks.portalCreate.mockRejectedValue(
      new Stripe.errors.StripeInvalidRequestError({
        type: "invalid_request_error",
        message: "No configuration provided",
      }),
    );
    expect((await portal()).status).toBe(502);
    expect(logged).toHaveBeenCalledOnce();
    logged.mockRestore();
  });

  it("needs a billing account first", async () => {
    mocks.stored = null;
    expect((await portal()).status).toBe(409);
  });
});

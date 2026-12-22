import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { database } = vi.hoisted(() => ({
  database: vi.fn(() => {
    throw new Error("The database must not be read.");
  }),
}));
vi.mock("@/db", () => ({
  db: { select: database, execute: database, insert: database, update: database },
}));
vi.mock("@/lib/organizations/request-context", () => ({
  getOrganizationRequestContext: vi.fn(async () => null),
}));
import { getOrganizationRequestContext } from "@/lib/organizations/request-context";
import { POST as checkout } from "@/app/api/billing/checkout/route";
import { POST as portal } from "@/app/api/billing/portal/route";
import { stripeBilling } from "@/ee/billing/stripe-client";
import { readOrganizationPlan } from "@/lib/billing/organization-plan";

/**
 * Decision 0034: off our hosted deployment the hosted-only modules are inert,
 * whatever else is configured. The suite's default environment is hosted
 * (`vitest.config.ts`), so each test here takes the marker away.
 */
describe("a self-hosted instance", () => {
  beforeEach(() => {
    vi.stubEnv("HYPEQUERY_CLOUD_REGION", "");
    vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_example");
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    database.mockClear();
  });

  it("has no billing, even with a Stripe key", () => {
    expect(stripeBilling()).toBeNull();
  });

  it.each([
    ["checkout", checkout],
    ["portal", portal],
  ] as const)("returns 404 for %s before checking the origin or session", async (path, post) => {
    vi.stubEnv("BETTER_AUTH_URL", "http://localhost:3000");
    const url = `http://localhost:3000/api/billing/${path}`;
    for (const origin of ["http://localhost:3000", "https://other.example"]) {
      const response = await post(new Request(url, { method: "POST", headers: { origin } }));
      expect(response.status).toBe(404);
    }
    expect(getOrganizationRequestContext).not.toHaveBeenCalled();
  });

  it("puts every organisation on the self-hosted plan, with no limits and no read", async () => {
    await expect(readOrganizationPlan("org-1")).resolves.toEqual({
      plan: "self_hosted",
      tier: "oss",
      allowances: expect.objectContaining({ executions: null, projects: null, seats: null }),
      trialEndsAt: null,
    });
    // A key we didn't sign changes nothing.
    vi.stubEnv("HYPEQUERY_EE_LICENSE_KEY", "hq_ee_example");
    await expect(readOrganizationPlan("org-1")).resolves.toMatchObject({
      plan: "self_hosted",
      tier: "oss",
    });
    expect(database).not.toHaveBeenCalled();
  });
});

describe("our hosted deployment", () => {
  it("still reads the billing configuration", () => {
    vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_example");
    expect(stripeBilling()).not.toBeNull();
    vi.unstubAllEnvs();
  });
});

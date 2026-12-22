import { describe, expect, it, vi } from "vitest";

/**
 * No plan sets gateway scopes yet (decision 0010), so the layering is checked
 * against a catalog that does: deployment defaults, then the plan, then the
 * operator's `limits_json`.
 */
vi.mock("@/lib/billing/plan-catalog", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/billing/plan-catalog")>();
  const gateway = {
    organization: { requestsPerMinute: 9_000, maxConcurrent: 128 },
    user: { dailyExecutions: 50_000 },
  };
  return {
    ...original,
    planAllowances: (plan: unknown) =>
      plan === "pro" ? { ...original.PLAN_CATALOG.pro, gateway } : original.planAllowances(plan),
  };
});

import {
  applyOrganizationGatewayLimits,
  applyPlanGatewayLimits,
  BETA_SHARED_GATEWAY_LIMITS,
} from "./shared-gateway-limits";

describe("a plan that sets gateway scopes", () => {
  const planned = applyPlanGatewayLimits(BETA_SHARED_GATEWAY_LIMITS, "pro");

  it("replaces only the organisation and per-user fields it names", () => {
    expect(planned).toEqual({
      ...BETA_SHARED_GATEWAY_LIMITS,
      organization: { requestsPerMinute: 9_000, burst: 300, maxConcurrent: 128 },
      user: { ...BETA_SHARED_GATEWAY_LIMITS.user, dailyExecutions: 50_000 },
    });
    expect(BETA_SHARED_GATEWAY_LIMITS.organization.requestsPerMinute).toBe(3_000);
  });

  it("leaves other plans, and organisations with no row, on the defaults", () => {
    for (const plan of ["beta", "starter", undefined, "enterprise"]) {
      expect(applyPlanGatewayLimits(BETA_SHARED_GATEWAY_LIMITS, plan)).toBe(
        BETA_SHARED_GATEWAY_LIMITS,
      );
    }
  });

  it("gives way to the operator's override, field by field", () => {
    const limits = applyOrganizationGatewayLimits(planned, {
      organization: { maxConcurrent: 32 },
    });
    expect(limits.organization).toEqual({
      requestsPerMinute: 9_000,
      burst: 300,
      maxConcurrent: 32,
    });
    expect(limits.user.dailyExecutions).toBe(50_000);
  });
});

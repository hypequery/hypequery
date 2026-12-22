import { describe, expect, it } from "vitest";

import { ORGANIZATION_PLANS } from "@/lib/billing/plan-catalog";
import {
  applyProjectTenantLimits,
  applyOrganizationGatewayLimits,
  applyPlanGatewayLimits,
  BETA_SHARED_GATEWAY_LIMITS,
  LOCAL_SHARED_GATEWAY_LIMITS,
  sharedGatewayLimitsFromEnvironment,
} from "./shared-gateway-limits";

describe("sharedGatewayLimitsFromEnvironment", () => {
  it("uses the beta limits in production and the tight ones elsewhere", () => {
    expect(sharedGatewayLimitsFromEnvironment({ NODE_ENV: "production" })).toEqual(
      BETA_SHARED_GATEWAY_LIMITS,
    );
    expect(sharedGatewayLimitsFromEnvironment({ NODE_ENV: "development" })).toEqual(
      LOCAL_SHARED_GATEWAY_LIMITS,
    );
  });

  // One variable, one meaning: the existing per-identity settings still apply.
  it("takes the identity rate and concurrency from the existing gateway variables", () => {
    const limits = sharedGatewayLimitsFromEnvironment({
      NODE_ENV: "production",
      HYPEQUERY_GATEWAY_MAX_REQUESTS_PER_WINDOW: "100",
      HYPEQUERY_GATEWAY_RATE_WINDOW_MS: "30000",
      HYPEQUERY_GATEWAY_MAX_CONCURRENT_PER_IDENTITY: "4",
    });
    expect(limits.identity).toMatchObject({ requestsPerMinute: 200, maxConcurrent: 4 });
  });

  it("reads the project and organisation variables", () => {
    const limits = sharedGatewayLimitsFromEnvironment({
      NODE_ENV: "production",
      HYPEQUERY_GATEWAY_ORGANIZATION_MAX_CONCURRENT: "128",
      HYPEQUERY_GATEWAY_PROJECT_BURST: "50",
    });
    expect(limits.organization.maxConcurrent).toBe(128);
    expect(limits.project.burst).toBe(50);
  });

  it("reads the per-user MCP variables", () => {
    const limits = sharedGatewayLimitsFromEnvironment({
      NODE_ENV: "production",
      HYPEQUERY_GATEWAY_USER_REQUESTS_PER_MINUTE: "240",
      HYPEQUERY_GATEWAY_USER_DAILY_EXECUTIONS: "10000",
    });
    expect(limits.user).toEqual({
      requestsPerMinute: 240,
      burst: BETA_SHARED_GATEWAY_LIMITS.user.burst,
      dailyExecutions: 10_000,
    });
  });

  it("refuses a value that isn't a positive integer", () => {
    expect(() =>
      sharedGatewayLimitsFromEnvironment({
        NODE_ENV: "production",
        HYPEQUERY_GATEWAY_ORGANIZATION_BURST: "0",
      }),
    ).toThrow(/HYPEQUERY_GATEWAY_ORGANIZATION_BURST/);
  });
});

describe("applyOrganizationGatewayLimits", () => {
  it("overrides only the fields an organisation sets", () => {
    const limits = applyOrganizationGatewayLimits(BETA_SHARED_GATEWAY_LIMITS, {
      organization: { maxConcurrent: 200 },
    });
    expect(limits.organization).toEqual({
      ...BETA_SHARED_GATEWAY_LIMITS.organization,
      maxConcurrent: 200,
    });
    expect(limits.identity).toEqual(BETA_SHARED_GATEWAY_LIMITS.identity);
  });

  it("lets an organisation override its per-user allowance", () => {
    const limits = applyOrganizationGatewayLimits(BETA_SHARED_GATEWAY_LIMITS, {
      user: { dailyExecutions: 20_000 },
    });
    expect(limits.user).toEqual({ ...BETA_SHARED_GATEWAY_LIMITS.user, dailyExecutions: 20_000 });
    expect(limits.organization).toEqual(BETA_SHARED_GATEWAY_LIMITS.organization);
  });

  // A bad row can only fall back to the deployment defaults, never to unlimited.
  it("ignores an override that doesn't parse", () => {
    for (const override of [
      { organization: { maxConcurrent: 0 } },
      { organization: { maxConcurrent: "lots" } },
      { user: { dailyExecutions: 0 } },
      { unknown: {} },
      "not an object",
      null,
    ]) {
      expect(applyOrganizationGatewayLimits(BETA_SHARED_GATEWAY_LIMITS, override)).toEqual(
        BETA_SHARED_GATEWAY_LIMITS,
      );
    }
  });

  it("ignores an override that still names an `environment` tier", () => {
    expect(
      applyOrganizationGatewayLimits(BETA_SHARED_GATEWAY_LIMITS, { environment: { burst: 7 } }),
    ).toBe(BETA_SHARED_GATEWAY_LIMITS);
  });

  it("lets an operator override an organisation's per-tenant default", () => {
    const limits = applyOrganizationGatewayLimits(BETA_SHARED_GATEWAY_LIMITS, {
      tenant: { dailyExecutions: 100_000 },
    });
    expect(limits.tenant).toEqual({
      ...BETA_SHARED_GATEWAY_LIMITS.tenant,
      dailyExecutions: 100_000,
    });
  });
});

describe("per-tenant limits", () => {
  it("reads the per-tenant variables", () => {
    const limits = sharedGatewayLimitsFromEnvironment({
      NODE_ENV: "production",
      HYPEQUERY_GATEWAY_TENANT_REQUESTS_PER_MINUTE: "100",
      HYPEQUERY_GATEWAY_TENANT_DAILY_EXECUTIONS: "50000",
    });
    expect(limits.tenant).toEqual({
      requestsPerMinute: 100,
      burst: BETA_SHARED_GATEWAY_LIMITS.tenant.burst,
      dailyExecutions: 50_000,
    });
  });

  it("keeps the organisation's default where a project sets nothing", () => {
    expect(applyProjectTenantLimits(BETA_SHARED_GATEWAY_LIMITS, undefined)).toBe(
      BETA_SHARED_GATEWAY_LIMITS,
    );
    expect(
      applyProjectTenantLimits(BETA_SHARED_GATEWAY_LIMITS, {
        requestsPerMinute: null,
        dailyExecutions: 50,
      }).tenant,
    ).toEqual({ ...BETA_SHARED_GATEWAY_LIMITS.tenant, dailyExecutions: 50 });
  });

  it("replaces only the tenant's limits, capping the burst at the set rate", () => {
    const limits = applyProjectTenantLimits(BETA_SHARED_GATEWAY_LIMITS, {
      requestsPerMinute: 10,
      dailyExecutions: null,
    });
    expect(limits.tenant).toEqual({
      requestsPerMinute: 10,
      burst: 10,
      dailyExecutions: BETA_SHARED_GATEWAY_LIMITS.tenant.dailyExecutions,
    });
    expect(limits.project).toEqual(BETA_SHARED_GATEWAY_LIMITS.project);
    expect(
      applyProjectTenantLimits(BETA_SHARED_GATEWAY_LIMITS, {
        requestsPerMinute: 1_000,
        dailyExecutions: null,
      }).tenant.burst,
    ).toBe(BETA_SHARED_GATEWAY_LIMITS.tenant.burst);
  });
});

describe("applyPlanGatewayLimits", () => {
  it("keeps the deployment defaults for every plan until load tests justify more (0010)", () => {
    for (const plan of ORGANIZATION_PLANS) {
      expect(applyPlanGatewayLimits(BETA_SHARED_GATEWAY_LIMITS, plan)).toEqual(
        BETA_SHARED_GATEWAY_LIMITS,
      );
    }
  });

  it("reads an unknown plan as the default plan, never as unlimited", () => {
    expect(applyPlanGatewayLimits(LOCAL_SHARED_GATEWAY_LIMITS, "enterprise")).toEqual(
      LOCAL_SHARED_GATEWAY_LIMITS,
    );
  });
});

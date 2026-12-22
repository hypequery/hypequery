import { describe, expect, it } from "vitest";

import { ENTITLEMENTS, PLAN_ENTITLEMENTS, hasEntitlement } from "./entitlements";
import { instanceHasEntitlement, instancePlan, isHostedCloud, planOf } from "./instance";
import { planOfLicenseKey, selfHostedPlan } from "./plans";

describe("plan entitlements", () => {
  it("pins what each plan includes", () => {
    expect(PLAN_ENTITLEMENTS).toEqual({
      "cloud:beta": [
        "cloud-billing",
        "cloud-beta-gate",
        "cloud-signup-alerts",
        "cloud-eval-organizations",
        "cloud-agent-feedback-digest",
        "audit-log-viewer",
        "audit-log-export",
      ],
      "cloud:starter": PLAN_ENTITLEMENTS["cloud:beta"],
      "cloud:pro": PLAN_ENTITLEMENTS["cloud:beta"],
      oss: ["telemetry-opt-out"],
      "self-hosted:pro": ["audit-log-viewer", "audit-log-export", "white-label"],
      "self-hosted:enterprise": [
        "audit-log-viewer",
        "audit-log-export",
        "white-label",
        "retention-controls",
        "organization-creators",
        "admin-api",
        "scim",
        "project-roles",
      ],
    });
  });

  it("names only known entitlements", () => {
    for (const entitlements of Object.values(PLAN_ENTITLEMENTS)) {
      for (const entitlement of entitlements) expect(ENTITLEMENTS).toContain(entitlement);
    }
  });

  it("keeps how we run our own service off every self-hosted plan", () => {
    const hostedOnly = ENTITLEMENTS.filter((entitlement) => entitlement.startsWith("cloud-"));
    for (const plan of ["oss", "self-hosted:pro", "self-hosted:enterprise"] as const) {
      for (const entitlement of hostedOnly) expect(hasEntitlement(plan, entitlement)).toBe(false);
    }
  });

  it("lets only an unlicensed instance turn telemetry off", () => {
    expect(hasEntitlement("oss", "telemetry-opt-out")).toBe(true);
    expect(hasEntitlement("self-hosted:pro", "telemetry-opt-out")).toBe(false);
    expect(hasEntitlement("self-hosted:enterprise", "telemetry-opt-out")).toBe(false);
  });
});

describe("licence keys", () => {
  it("names a plan by prefix", () => {
    expect(planOfLicenseKey("hq_pro_abc")).toBe("self-hosted:pro");
    expect(planOfLicenseKey("hq_ee_abc")).toBe("self-hosted:enterprise");
  });

  it("names no plan for an unknown or bare prefix", () => {
    expect(planOfLicenseKey("hq_pro_")).toBeNull();
    expect(planOfLicenseKey("langfuse_ee_abc")).toBeNull();
    expect(selfHostedPlan(undefined)).toBe("oss");
    expect(selfHostedPlan("nonsense")).toBe("oss");
  });
});

describe("the instance", () => {
  it("is self-hosted and open source with nothing set", () => {
    expect(isHostedCloud({})).toBe(false);
    expect(instancePlan({})).toBe("oss");
    expect(planOf("pro", {})).toBe("oss");
    expect(instanceHasEntitlement("cloud-billing", {})).toBe(false);
  });

  it("takes its plan from the licence key when self-hosted", () => {
    const environment = { HYPEQUERY_EE_LICENSE_KEY: " hq_ee_123 " };
    expect(instancePlan(environment)).toBe("self-hosted:enterprise");
    expect(planOf("beta", environment)).toBe("self-hosted:enterprise");
    expect(instanceHasEntitlement("audit-log-viewer", environment)).toBe(true);
  });

  it("is our hosted deployment only with a region, and then plans are per organisation", () => {
    const environment = { HYPEQUERY_CLOUD_REGION: "eu", HYPEQUERY_EE_LICENSE_KEY: "hq_ee_123" };
    expect(isHostedCloud(environment)).toBe(true);
    expect(instancePlan(environment)).toBeNull();
    expect(planOf("starter", environment)).toBe("cloud:starter");
    expect(instanceHasEntitlement("cloud-billing", environment)).toBe(true);
    expect(isHostedCloud({ HYPEQUERY_CLOUD_REGION: "  " })).toBe(false);
  });
});

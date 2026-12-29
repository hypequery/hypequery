import { describe, expect, it, vi } from "vitest";

import { ENTITLEMENTS, PLAN_ENTITLEMENTS, hasEntitlement } from "./entitlements";
import { HOSTED_ENTITLEMENTS, instanceHasEntitlement, isHostedCloud } from "./instance";
import { instancePlan } from "./instance-plan";
import { signLicense } from "./license.fixtures";

vi.mock("./license-public-keys", async () => ({
  LICENSE_PUBLIC_KEYS: [(await import("./license.fixtures")).TEST_PUBLIC_KEY],
}));

describe("plan entitlements", () => {
  it("pins what each plan includes", () => {
    expect(PLAN_ENTITLEMENTS).toEqual({
      "cloud:beta": ["audit-log-viewer", "audit-log-export", "dashboard-access", "dataset-access"],
      "cloud:starter": [
        "audit-log-viewer",
        "audit-log-export",
        "dashboard-access",
        "dataset-access",
      ],
      "cloud:pro": ["audit-log-viewer", "audit-log-export", "dashboard-access", "dataset-access"],
      oss: [],
      "self-hosted:enterprise": [
        "audit-log-viewer",
        "audit-log-export",
        "dashboard-access",
        "dataset-access",
      ],
    });
  });

  it("gives enterprise everything there is to buy, and open source none of it", () => {
    for (const entitlement of ENTITLEMENTS) {
      expect(hasEntitlement("self-hosted:enterprise", entitlement)).toBe(true);
      expect(hasEntitlement("oss", entitlement)).toBe(false);
    }
  });
});

describe("the instance", () => {
  const licensed = { HYPEQUERY_EE_LICENSE_KEY: signLicense() };

  it("is self-hosted and open source with nothing set", () => {
    expect(isHostedCloud({})).toBe(false);
    expect(instancePlan({})).toBe("oss");
  });

  it("takes its plan from the licence when self-hosted", () => {
    expect(instancePlan(licensed)).toBe("self-hosted:enterprise");
  });

  it("is our hosted deployment only with a region, and then has no plan of its own", () => {
    expect(isHostedCloud({ HYPEQUERY_CLOUD_REGION: "eu" })).toBe(true);
    expect(instancePlan({ ...licensed, HYPEQUERY_CLOUD_REGION: "eu" })).toBeNull();
    expect(isHostedCloud({ HYPEQUERY_CLOUD_REGION: "  " })).toBe(false);
  });

  it("runs our own service's features only when hosted: no licence turns them on", () => {
    for (const entitlement of HOSTED_ENTITLEMENTS) {
      expect(instanceHasEntitlement(entitlement, { HYPEQUERY_CLOUD_REGION: "eu" })).toBe(true);
      expect(instanceHasEntitlement(entitlement, {})).toBe(false);
      expect(instanceHasEntitlement(entitlement, licensed)).toBe(false);
    }
  });
});

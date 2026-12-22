import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { rows, select } = vi.hoisted(() => {
  const rows: Record<string, unknown>[] = [];
  const chain = { from: () => chain, where: () => chain, limit: async () => rows };
  return { rows, select: vi.fn(() => chain) };
});
vi.mock("@/db", () => ({ db: { select } }));
vi.mock("@/lib/entitlements/license-public-keys", async () => ({
  LICENSE_PUBLIC_KEYS: [(await import("@/lib/entitlements/license.fixtures")).TEST_PUBLIC_KEY],
}));
// Only the top hosted plan has the export here, so a check that ignores the
// organisation's own plan can't pass.
vi.mock("@/lib/entitlements/entitlements", async (original) => {
  const actual = await original<typeof import("@/lib/entitlements/entitlements")>();
  const plans: Record<string, readonly string[]> = {
    ...actual.PLAN_ENTITLEMENTS,
    "cloud:beta": ["audit-log-viewer"],
    "cloud:starter": ["audit-log-viewer"],
  };
  return {
    ...actual,
    hasEntitlement: (plan: string, entitlement: string) => plans[plan]!.includes(entitlement),
  };
});

import { auditLogExportEnabled, auditLogViewerEnabled } from "@/ee/audit-log/access";
import { signLicense } from "@/lib/entitlements/license.fixtures";
import { organizationHasEntitlement } from "./organization-entitlements";

beforeEach(() => {
  rows.length = 0;
  select.mockClear();
});
afterEach(() => vi.unstubAllEnvs());

describe("on our hosted deployment", () => {
  beforeEach(() => vi.stubEnv("HYPEQUERY_CLOUD_REGION", "eu"));

  it("follows the plan the organisation is on, not the deployment", async () => {
    await expect(organizationHasEntitlement("org-1", "audit-log-export")).resolves.toBe(false);
    rows.push({ plan: "pro", stripeSubscriptionId: "sub_1", status: "active" });
    await expect(organizationHasEntitlement("org-1", "audit-log-export")).resolves.toBe(true);
    // A subscription that ended drops back to the trial plan.
    rows[0] = { plan: "pro", stripeSubscriptionId: "sub_1", status: "canceled" };
    await expect(auditLogExportEnabled("org-1")).resolves.toBe(false);
    await expect(auditLogViewerEnabled("org-1")).resolves.toBe(true);
  });
});

describe("on a self-hosted instance", () => {
  beforeEach(() => vi.stubEnv("HYPEQUERY_CLOUD_REGION", ""));

  it("follows the instance's licence, and reads no subscription", async () => {
    rows.push({ plan: "pro", stripeSubscriptionId: null, status: null });
    await expect(auditLogViewerEnabled("org-1")).resolves.toBe(false);
    vi.stubEnv("HYPEQUERY_EE_LICENSE_KEY", signLicense());
    await expect(auditLogViewerEnabled("org-1")).resolves.toBe(true);
    expect(select).not.toHaveBeenCalled();
  });
});

import type { ReactElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getOrganizationContext: vi.fn(),
  organizationHasEntitlement: vi.fn(),
}));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/components/settings/settings-navigation", () => ({ SettingsNavigation: () => null }));
vi.mock("@/lib/organizations/request-context", () => ({
  getOrganizationContext: mocks.getOrganizationContext,
}));
vi.mock("@/lib/billing/organization-entitlements", () => ({
  organizationHasEntitlement: mocks.organizationHasEntitlement,
}));

import SettingsLayout from "./layout";

/** What the layout tells the navigation about the audit log link. */
async function canReadAudit() {
  const layout = (await SettingsLayout({ children: null })) as ReactElement<{
    children: ReactElement<{ canReadAudit: boolean }>;
  }>;
  return layout.props.children.props.canReadAudit;
}

const signedInAs = (role: string) =>
  mocks.getOrganizationContext.mockResolvedValue({
    membership: { role },
    organization: { id: "organization-1" },
  });

beforeEach(() => vi.resetAllMocks());

describe("the audit log link in Settings", () => {
  it.each([true, false])("follows an admin's organisation plan (%s)", async (included) => {
    signedInAs("admin");
    mocks.organizationHasEntitlement.mockResolvedValue(included);
    expect(await canReadAudit()).toBe(included);
    expect(mocks.organizationHasEntitlement).toHaveBeenCalledWith(
      "organization-1",
      "audit-log-viewer",
    );
  });

  it("is hidden from a role that can't read it, without looking up the plan", async () => {
    signedInAs("member");
    expect(await canReadAudit()).toBe(false);
    mocks.getOrganizationContext.mockResolvedValue(null);
    expect(await canReadAudit()).toBe(false);
    expect(mocks.organizationHasEntitlement).not.toHaveBeenCalled();
  });
});

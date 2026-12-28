import type { ReactElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getOrganizationContext: vi.fn(),
  organizationHasEntitlement: vi.fn(),
  readRetention: vi.fn(),
}));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/components/settings/settings-navigation", () => ({ SettingsNavigation: () => null }));
vi.mock("@/lib/organizations/request-context", () => ({
  getOrganizationContext: mocks.getOrganizationContext,
}));
vi.mock("@/lib/billing/organization-entitlements", () => ({
  organizationHasEntitlement: mocks.organizationHasEntitlement,
}));
vi.mock("@/lib/retention/store", () => ({ readRetention: mocks.readRetention }));

import SettingsLayout from "./layout";

/** What the layout tells the navigation. */
async function navigation() {
  const layout = (await SettingsLayout({ children: null })) as ReactElement<{
    children: ReactElement<{ canReadAudit: boolean; canManageRetention: boolean }>;
  }>;
  return layout.props.children.props;
}
const canReadAudit = async () => (await navigation()).canReadAudit;
const canManageRetention = async () => (await navigation()).canManageRetention;

const signedInAs = (role: string) =>
  mocks.getOrganizationContext.mockResolvedValue({
    membership: { role },
    organization: { id: "organization-1" },
  });

const NOTHING_SET = { requestLogs: null, chats: null, auditLog: null };

beforeEach(() => {
  vi.resetAllMocks();
  mocks.readRetention.mockResolvedValue(NOTHING_SET);
});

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

describe("the data retention link in Settings", () => {
  it.each([true, false])("follows an admin's organisation plan (%s)", async (included) => {
    signedInAs("admin");
    mocks.organizationHasEntitlement.mockResolvedValue(included);
    expect(await canManageRetention()).toBe(included);
    expect(mocks.organizationHasEntitlement).toHaveBeenCalledWith(
      "organization-1",
      "custom-data-retention",
    );
  });

  it("stays while a period set under an earlier licence applies", async () => {
    signedInAs("admin");
    mocks.organizationHasEntitlement.mockResolvedValue(false);
    mocks.readRetention.mockResolvedValue({ ...NOTHING_SET, chats: 30 });
    expect(await canManageRetention()).toBe(true);
  });

  it("is hidden from a role that can't manage the organisation, reading nothing", async () => {
    signedInAs("member");
    expect(await canManageRetention()).toBe(false);
    expect(mocks.readRetention).not.toHaveBeenCalled();
  });
});

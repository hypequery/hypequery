import { describe, expect, it, vi } from "vitest";

vi.mock("@/db", () => ({ db: {} }));

import {
  admitNewAccount,
  joinDefaultOrganization,
  type DefaultOrganizationStore,
  type NewAccountStore,
} from "./new-accounts";
import { SIGNUP_DISABLED } from "./refusals";

function accounts(overrides: Partial<NewAccountStore> = {}): NewAccountStore {
  return {
    hasAnyUser: vi.fn(async () => true),
    hasPendingInvitation: vi.fn(async () => false),
    ...overrides,
  };
}

describe("AUTH_DISABLE_SIGNUP (decision 0034 §9)", () => {
  const person = { email: " Jane@Acme.com " };

  it("lets anyone in while sign-up is open, without a read", async () => {
    const store = accounts();
    await expect(
      admitNewAccount(person, { signUpDisabled: false }, store),
    ).resolves.toBeUndefined();
    expect(store.hasAnyUser).not.toHaveBeenCalled();
  });

  it("always admits the first account on an empty instance", async () => {
    const store = accounts({ hasAnyUser: vi.fn(async () => false) });
    await expect(admitNewAccount(person, { signUpDisabled: true }, store)).resolves.toBeUndefined();
  });

  it("admits an invited address, compared lowercased, and refuses everyone else", async () => {
    const invited = accounts({ hasPendingInvitation: vi.fn(async () => true) });
    await expect(
      admitNewAccount(person, { signUpDisabled: true }, invited),
    ).resolves.toBeUndefined();
    expect(invited.hasPendingInvitation).toHaveBeenCalledWith("jane@acme.com", expect.any(Date));

    await expect(
      admitNewAccount(person, { signUpDisabled: true }, accounts()),
    ).rejects.toMatchObject({
      body: { code: SIGNUP_DISABLED },
    });
  });
});

describe("HYPEQUERY_DEFAULT_ORG_ID (decision 0034 §9)", () => {
  function organizations(overrides: Partial<DefaultOrganizationStore> = {}) {
    return {
      organizationExists: vi.fn(async () => true),
      memberCount: vi.fn(async () => 3),
      addMember: vi.fn(async () => undefined),
      ...overrides,
    } satisfies DefaultOrganizationStore;
  }
  const config = { defaultOrganization: { id: "org-1", role: "member" as const } };

  it("does nothing without a default organisation", async () => {
    const store = organizations();
    await expect(joinDefaultOrganization({ id: "u1" }, {}, store)).resolves.toBe("skipped");
    expect(store.addMember).not.toHaveBeenCalled();
  });

  it("makes the first member the Owner and everyone after the configured role", async () => {
    const empty = organizations({ memberCount: vi.fn(async () => 0) });
    await joinDefaultOrganization({ id: "u1" }, config, empty);
    expect(empty.addMember).toHaveBeenCalledWith({
      organizationId: "org-1",
      userId: "u1",
      role: "owner",
    });

    const staffed = organizations();
    await joinDefaultOrganization({ id: "u2" }, config, staffed);
    expect(staffed.addMember).toHaveBeenCalledWith({
      organizationId: "org-1",
      userId: "u2",
      role: "member",
    });
  });

  it("never fails the sign-up when the organisation is missing or the insert fails", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const missing = organizations({ organizationExists: vi.fn(async () => false) });
    await expect(joinDefaultOrganization({ id: "u1" }, config, missing)).resolves.toBe("skipped");
    const broken = organizations({
      addMember: vi.fn(async () => {
        throw new Error("boom");
      }),
    });
    await expect(joinDefaultOrganization({ id: "u1" }, config, broken)).resolves.toBe("skipped");
    warn.mockRestore();
    error.mockRestore();
  });
});

import { describe, expect, it, vi } from "vitest";

const findUserById = vi.hoisted(() => vi.fn());
vi.mock("@/auth", () => ({
  auth: { $context: Promise.resolve({ internalAdapter: { findUserById } }) },
}));

import { actingMemberSession, asActingMember, ACTING_MEMBER_PATHS } from "./acting-member";

describe("acting member sessions", () => {
  const member = { userId: "user-1", organizationId: "org-1" };

  it("hands the member's session only to the member-change and organisation-update endpoints, only inside the call", async () => {
    findUserById.mockResolvedValue({ id: "user-1", email: "ada@acme.test" });
    expect(actingMemberSession("/organization/remove-member")).toBeNull();

    const seen = await asActingMember(member, async () => ({
      remove: actingMemberSession("/organization/remove-member"),
      update: actingMemberSession("/organization/update"),
      others: [
        "/organization/leave",
        "/organization/delete",
        "/organization/create",
        "/organization/accept-invitation",
        "/organization/set-active",
        "/get-session",
        undefined,
      ].map(actingMemberSession),
    }));

    expect(seen.remove).toMatchObject({
      user: { id: "user-1", email: "ada@acme.test" },
      session: { userId: "user-1", activeOrganizationId: "org-1" },
    });
    expect(seen.update).toEqual(seen.remove);
    expect(seen.others.every((session) => session === null)).toBe(true);
    expect(actingMemberSession("/organization/remove-member")).toBeNull();
    expect(actingMemberSession("/organization/update")).toBeNull();
    // Deliberate: each path added here gets a session from an operation.
    expect([...ACTING_MEMBER_PATHS].sort()).toEqual([
      "/organization/cancel-invitation",
      "/organization/invite-member",
      "/organization/remove-member",
      "/organization/update",
      "/organization/update-member-role",
    ]);
  });

  it("refuses a member whose user is gone", async () => {
    findUserById.mockResolvedValue(null);
    const run = vi.fn();
    await expect(asActingMember(member, run)).rejects.toThrow();
    expect(run).not.toHaveBeenCalled();
  });
});

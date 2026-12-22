import { describe, expect, it } from "vitest";

import { memberActions } from "./member-management";

const owner = { userId: "owner", role: "owner" };
const admin = { userId: "admin", role: "admin" };
const developer = { userId: "dev", role: "member" };

describe("memberActions", () => {
  it("lets an owner change anyone else's role, including to owner, and remove them", () => {
    expect(memberActions(owner, developer)).toEqual({
      roles: ["owner", "admin", "member", "analyst"],
      canChangeRole: true,
      canRemove: true,
    });
    expect(memberActions(owner, { userId: "other-owner", role: "owner" }).canRemove).toBe(true);
  });

  it("lets an admin manage admins and developers, but never offers or touches owner", () => {
    expect(memberActions(admin, developer)).toEqual({
      roles: ["admin", "member", "analyst"],
      canChangeRole: true,
      canRemove: true,
    });
    expect(memberActions(admin, owner)).toEqual({
      roles: [],
      canChangeRole: false,
      canRemove: false,
    });
  });

  it("offers nothing on your own row, and nothing to a developer", () => {
    expect(memberActions(owner, owner).canRemove).toBe(false);
    expect(memberActions(admin, admin).canChangeRole).toBe(false);
    expect(memberActions(developer, admin).canRemove).toBe(false);
  });

  it("offers the analyst role", () => {
    expect(memberActions(admin, developer).roles).toContain("analyst");
  });
});

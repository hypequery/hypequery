import { describe, expect, it } from "vitest";
import {
  CAPABILITIES,
  INVITABLE_ROLES,
  can,
  canAssignRole,
  canInviteAsRole,
  roleLabel,
  rolesWith,
  type Capability,
  type Role,
} from "./capabilities";

/** Decisions 0014 §4 and 0015 §11, spelled out so a change to the matrix shows up in review. */
const MATRIX: Record<Role, readonly Capability[]> = {
  owner: CAPABILITIES,
  admin: CAPABILITIES,
  member: [
    "workspace:view",
    "deployment:publish",
    "cli:authorize",
    "logs:view-bodies",
    "query:view-sql",
    "embed:view",
    "feedback:create",
    "data:all-customers",
    "chat:ask",
  ],
  // Decision 0022: every member reads across customers in the app. 0014 §4: Analysts get
  // Production's chat and dashboards, nothing of the workspace.
  analyst: ["chat:ask", "feedback:create", "data:all-customers"],
};

describe("organization capabilities", () => {
  for (const [role, granted] of Object.entries(MATRIX)) {
    it.each(CAPABILITIES.map((capability) => [capability, granted.includes(capability)]))(
      `${role} %s → %s`,
      (capability, expected) => {
        expect(can(role, capability)).toBe(expected);
      },
    );
  }

  it("keeps keys, connections, members and project creation with Admins", () => {
    for (const role of ["member", "analyst"]) {
      expect(can(role, "credentials:manage")).toBe(false);
      expect(can(role, "connection:manage")).toBe(false);
      expect(can(role, "organization:manage")).toBe(false);
      expect(can(role, "project:create")).toBe(false);
      expect(can(role, "embed:manage")).toBe(false);
    }
  });

  it("lets Developers sign the CLI in with their own role, not Analysts (0019 §3)", () => {
    expect(rolesWith("cli:authorize")).toEqual(["owner", "admin", "member"]);
  });

  it("lists the roles with a capability, for checks made in SQL", () => {
    expect(rolesWith("mcp:connect")).toEqual(["owner", "admin"]);
    expect(rolesWith("workspace:view")).toEqual(["owner", "admin", "member"]);
  });

  it("keeps the audit log with Admins", () => {
    expect(can("owner", "audit:read")).toBe(true);
    expect(can("admin", "audit:read")).toBe(true);
    expect(can("member", "audit:read")).toBe(false);
    expect(can("analyst", "audit:read")).toBe(false);
  });

  it("lets every role report feedback from an agent", () => {
    expect(rolesWith("feedback:create")).toEqual(["owner", "admin", "member", "analyst"]);
  });

  it.each([undefined, null, "", "superuser", "constructor", "__proto__", "owner,admin"])(
    "refuses the unknown role %s",
    (role) => {
      for (const capability of CAPABILITIES) expect(can(role, capability)).toBe(false);
    },
  );
});

describe("role labels and invitations", () => {
  it("shows member as Developer", () => {
    expect(roleLabel("member")).toBe("Developer");
    expect(roleLabel("owner")).toBe("Owner");
    expect(roleLabel("analyst")).toBe("Analyst");
    expect(roleLabel(null)).toBe("Developer");
  });

  it("invites Analysts, now that they have Production's chat", () => {
    expect(canInviteAsRole("analyst")).toBe(true);
    expect(INVITABLE_ROLES).toEqual(["member", "admin", "analyst"]);
  });

  it("never invites owners or unknown roles", () => {
    expect(canInviteAsRole("owner")).toBe(false);
    expect(canInviteAsRole("superuser")).toBe(false);
    expect(canInviteAsRole(undefined)).toBe(false);
  });

  it("allows ownership transfer and Analyst in role changes", () => {
    expect(canAssignRole("owner")).toBe(true);
    expect(canAssignRole("member")).toBe(true);
    expect(canAssignRole("analyst")).toBe(true);
    expect(canAssignRole("member,admin")).toBe(false);
  });
});

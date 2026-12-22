import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
  class APIError extends Error {
    constructor(
      readonly status: string,
      readonly body: { message: string; code?: string },
    ) {
      super(body.message);
    }
  }
  return {
    APIError,
    createInvitation: vi.fn(),
    cancelInvitation: vi.fn(),
    updateMemberRole: vi.fn(),
    removeMember: vi.fn(),
    /** What the one `select … limit` reads: an invitation or a member of the caller's organisation. */
    rows: [] as Record<string, unknown>[],
    withAuditRequestActor: vi.fn((_actor: unknown, run: () => unknown) => run()),
    asActingMember: vi.fn((_member: unknown, run: () => unknown) => run()),
    revokeGatewayCredential: vi.fn(),
    revokeMcpOAuthGrant: vi.fn(),
    resolveProjectTarget: vi.fn(),
    provisionDeploymentTarget: vi.fn(),
    revokeManagementToken: vi.fn(),
  };
});

vi.mock("@/auth", () => ({
  auth: {
    api: {
      createInvitation: mocks.createInvitation,
      cancelInvitation: mocks.cancelInvitation,
      updateMemberRole: mocks.updateMemberRole,
      removeMember: mocks.removeMember,
    },
  },
}));
vi.mock("@/db/schema", () => ({
  invitation: { id: "id", organizationId: "organization_id", status: "status" },
  member: { id: "id", userId: "user_id", role: "role", organizationId: "organization_id" },
}));
type Condition = { readonly column: string; readonly value: unknown };
vi.mock("drizzle-orm", () => ({
  and: (...conditions: Condition[]) => conditions,
  eq: (column: string, value: unknown) => ({ column, value }),
}));
vi.mock("@/db", () => ({
  db: {
    select: () => ({
      from: () => ({
        // Applies a condition on any column the seeded rows carry (an invitation's status).
        where: (conditions: Condition[]) => ({
          limit: async () =>
            mocks.rows.filter((row) =>
              conditions.every(({ column, value }) => !(column in row) || row[column] === value),
            ),
        }),
      }),
    }),
  },
}));
vi.mock("better-auth/api", () => ({ APIError: mocks.APIError }));
vi.mock("@/lib/audit/actor", () => ({ withAuditRequestActor: mocks.withAuditRequestActor }));
vi.mock("@/lib/organizations/acting-member", () => ({ asActingMember: mocks.asActingMember }));
vi.mock("@/lib/gateway-credentials/store", () => ({
  revokeGatewayCredential: mocks.revokeGatewayCredential,
}));
vi.mock("@/lib/mcp-oauth/provider-grants", () => ({
  revokeMcpOAuthGrant: mocks.revokeMcpOAuthGrant,
}));
vi.mock("@/lib/management-tokens/store", () => ({
  revokeManagementToken: mocks.revokeManagementToken,
}));
vi.mock("@/lib/projects/project-target", () => ({
  resolveProjectTarget: mocks.resolveProjectTarget,
}));
vi.mock("@/lib/projects/provisioning", () => ({
  provisionDeploymentTarget: mocks.provisionDeploymentTarget,
}));

import { connectorTools } from "@/lib/connector/tools";
import type { OperationActor, OperationDefinition } from "./define";
import { OperationError } from "./errors";
import { apiKeysCreate, apiKeysRevoke, deployKeysCreate } from "./keys";
import { managementTokensRevoke } from "./management-tokens";
import {
  membersCancelInvitation,
  membersChangeRole,
  membersInvite,
  membersList,
  membersRemove,
} from "./members";
import { projectsCreate } from "./projects";
import { runOperation } from "./run";

const request = new Request("https://cloud.hypequery.com/v1/org/members/invitations", {
  method: "POST",
  headers: { authorization: "Bearer session-token" },
});
const actor = (
  via: OperationActor["via"] = "bearer",
  extra: Partial<OperationActor> = {},
): OperationActor => ({
  userId: "user-id",
  organizationId: "org",
  organizationSlug: "acme",
  role: "admin",
  via,
  ...extra,
});
const tokenActor = (extra: Partial<NonNullable<OperationActor["managementToken"]>> = {}) =>
  actor("management-token", {
    managementToken: { id: "token-id", capabilities: null, projectId: null, ...extra },
  });
const run = (operation: unknown, raw: Record<string, unknown>, who = actor()) =>
  runOperation(operation as OperationDefinition, who, raw, {
    requestId: "req_test",
    origin: "https://cloud.hypequery.com",
    request,
  });
async function code(promise: Promise<unknown>) {
  try {
    await promise;
    return null;
  } catch (error) {
    if (error instanceof OperationError) return error.code;
    throw error;
  }
}

describe("members", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.rows = [];
  });

  it("cancels only an invitation of the caller's own organisation", async () => {
    expect(
      await code(run(membersCancelInvitation, { invitation: "inv-elsewhere", confirm: true })),
    ).toBe("MEMBER_NOT_FOUND");
    expect(mocks.cancelInvitation).not.toHaveBeenCalled();

    mocks.rows = [{ id: "inv-1" }];
    await run(membersCancelInvitation, { invitation: "inv-1", confirm: true });
    expect(mocks.cancelInvitation).toHaveBeenCalledWith(
      expect.objectContaining({ body: { invitationId: "inv-1" } }),
    );
  });

  it("cancels only a pending invitation, so an accepted one is never marked canceled", async () => {
    for (const status of ["accepted", "rejected", "canceled"]) {
      mocks.rows = [{ id: "inv-1", status }];
      expect(await code(run(membersCancelInvitation, { invitation: "inv-1", confirm: true }))).toBe(
        "MEMBER_NOT_FOUND",
      );
    }
    expect(mocks.cancelInvitation).not.toHaveBeenCalled();

    mocks.rows = [{ id: "inv-1", status: "pending" }];
    await run(membersCancelInvitation, { invitation: "inv-1", confirm: true });
    expect(mocks.cancelInvitation).toHaveBeenCalledTimes(1);
  });

  it("invites through Better Auth as the calling member, never with the request's credentials", async () => {
    mocks.createInvitation.mockResolvedValue({ id: "inv-1", email: "sam@acme.test" });

    await expect(run(membersInvite, { email: "sam@acme.test", role: "member" })).resolves.toEqual({
      invitation: { id: "inv-1", email: "sam@acme.test" },
    });
    const call = mocks.createInvitation.mock.calls[0]![0] as { headers: Headers; body: unknown };
    expect(call.body).toEqual({ email: "sam@acme.test", role: "member", organizationId: "org" });
    expect(call.headers.has("authorization")).toBe(false);
    expect(mocks.asActingMember).toHaveBeenCalledWith(
      expect.objectContaining({ userId: "user-id", organizationId: "org" }),
      expect.any(Function),
    );
    expect(mocks.withAuditRequestActor).toHaveBeenCalledWith(
      { userId: "user-id" },
      expect.any(Function),
    );
  });

  it("attributes changes to the management token or connector grant the member used", async () => {
    mocks.createInvitation.mockResolvedValue({ id: "inv-1" });

    await run(membersInvite, { email: "sam@acme.test", role: "member" }, tokenActor());
    await run(
      membersInvite,
      { email: "sam@acme.test", role: "admin" },
      actor("oauth", { connectorGrant: { id: "grant-id" } }),
    );

    expect(mocks.withAuditRequestActor.mock.calls.map((call) => call[0])).toEqual([
      { userId: "user-id", via: "management-token", credentialId: "token-id" },
      { userId: "user-id", via: "connector", credentialId: "grant-id" },
    ]);
  });

  it("maps Better Auth's refusals: the invite domain policy, roles and the last owner", async () => {
    mocks.createInvitation.mockRejectedValue(
      new mocks.APIError("FORBIDDEN", { message: "This email domain is not approved." }),
    );
    expect(
      await code(run(membersInvite, { email: "sam@other.test", role: "member" }, tokenActor())),
    ).toBe("FORBIDDEN");

    mocks.rows = [{ id: "m-2", userId: "user-2", role: "member" }];
    mocks.removeMember.mockRejectedValue(
      new mocks.APIError("UNAUTHORIZED", { message: "You are not allowed to delete this member" }),
    );
    expect(await code(run(membersRemove, { member: "m-2", confirm: true }))).toBe("FORBIDDEN");

    mocks.removeMember.mockRejectedValue(
      new mocks.APIError("BAD_REQUEST", { message: "You cannot leave as the only owner" }),
    );
    expect(await code(run(membersRemove, { member: "m-2", confirm: true }))).toBe("INVALID_INPUT");
  });

  it("answers the plan's seat limit as PLAN_SEAT_LIMIT, with the hook's message", async () => {
    const message =
      "The Trial plan includes 5 seats, pending invitations included. Remove a member or cancel an invitation to free one.";
    mocks.createInvitation.mockRejectedValue(
      new mocks.APIError("PAYMENT_REQUIRED", { message, code: "HQ_CLOUD_PLAN_SEAT_LIMIT" }),
    );
    const refused = run(membersInvite, { email: "sam@acme.test", role: "member" });
    await expect(refused).rejects.toMatchObject({ code: "PLAN_SEAT_LIMIT", message });
  });

  it("refuses invitations Better Auth wouldn't accept before calling it", async () => {
    expect(await code(run(membersInvite, { email: "sam@acme.test", role: "owner" }))).toBe(
      "INVALID_INPUT",
    );
    expect(await code(run(membersInvite, { email: "sam@acme.test", role: "analyst" }))).toBe(
      "INVALID_INPUT",
    );
    expect(mocks.createInvitation).not.toHaveBeenCalled();
  });

  describe("role changes and removal", () => {
    const owner = { userId: "owner-2", role: "owner" };
    const developer = { userId: "dev-1", role: "member" };
    const change = (target: { userId: string; role: string }, role: string, who = actor()) => {
      mocks.rows = [{ id: "m-target", ...target }];
      return code(run(membersChangeRole, { member: "m-target", role, confirm: true }, who));
    };
    const remove = (target: { userId: string; role: string }, who = actor()) => {
      mocks.rows = [{ id: "m-target", ...target }];
      return code(run(membersRemove, { member: "m-target", confirm: true }, who));
    };

    beforeEach(() => {
      mocks.updateMemberRole.mockResolvedValue({ id: "m-target", role: "admin" });
      mocks.removeMember.mockResolvedValue({ member: { id: "m-target" } });
    });

    it("lets an Admin promote and demote Developers and Admins", async () => {
      expect(await change(developer, "admin")).toBeNull();
      expect(mocks.updateMemberRole).toHaveBeenCalledWith({
        headers: expect.any(Headers),
        body: { memberId: "m-target", role: "admin", organizationId: "org" },
      });
      expect(await change({ userId: "admin-2", role: "admin" }, "member")).toBeNull();
    });

    it("keeps the Owner role with Owners", async () => {
      expect(await change(developer, "owner")).toBe("FORBIDDEN");
      expect(await change(owner, "member")).toBe("FORBIDDEN");
      expect(await remove(owner)).toBe("FORBIDDEN");
      expect(mocks.updateMemberRole).not.toHaveBeenCalled();
      expect(mocks.removeMember).not.toHaveBeenCalled();

      const asOwner = actor("bearer", { role: "owner" });
      expect(await change(developer, "owner", asOwner)).toBeNull();
      expect(await change(owner, "admin", asOwner)).toBeNull();
      expect(await remove(owner, asOwner)).toBeNull();
    });

    it("never changes or removes the caller, so the last Owner can't lock the organisation", async () => {
      const self = { userId: "user-id", role: "owner" };
      const asOwner = actor("bearer", { role: "owner" });
      expect(await change(self, "admin", asOwner)).toBe("FORBIDDEN");
      expect(await remove(self, asOwner)).toBe("FORBIDDEN");
      expect(mocks.updateMemberRole).not.toHaveBeenCalled();
      expect(mocks.removeMember).not.toHaveBeenCalled();
    });

    it("can't reach a member of another organisation", async () => {
      mocks.rows = [];
      expect(
        await code(run(membersChangeRole, { member: "m-other", role: "admin", confirm: true })),
      ).toBe("MEMBER_NOT_FOUND");
      expect(await code(run(membersRemove, { member: "m-other", confirm: true }))).toBe(
        "MEMBER_NOT_FOUND",
      );
    });

    it("needs confirmation, organisation management, and a token that may use it", async () => {
      mocks.rows = [{ id: "m-target", ...developer }];
      expect(await code(run(membersRemove, { member: "m-target" }))).toBe("CONFIRMATION_REQUIRED");
      expect(await remove(developer, actor("bearer", { role: "member" }))).toBe("FORBIDDEN");
      expect(await remove(developer, actor("oauth", { role: "analyst" }))).toBe("FORBIDDEN");
      expect(await remove(developer, tokenActor({ capabilities: ["workspace:view"] }))).toBe(
        "FORBIDDEN",
      );
      expect(await remove(developer, tokenActor({ projectId: "project-id" }))).toBe("FORBIDDEN");
      expect(mocks.removeMember).not.toHaveBeenCalled();

      expect(await remove(developer, tokenActor())).toBeNull();
      expect(mocks.removeMember).toHaveBeenCalledWith({
        headers: expect.any(Headers),
        body: { memberIdOrEmail: "m-target", organizationId: "org" },
      });
    });
  });

  it("offers member reads and removals on the connector, but not invitations, role changes or key creation", () => {
    const tools = connectorTools([
      membersList,
      membersInvite,
      membersCancelInvitation,
      membersChangeRole,
      membersRemove,
      apiKeysCreate,
      deployKeysCreate,
      apiKeysRevoke,
    ] as never);
    const names = tools.map((tool) => tool.tool.name);
    expect(names).toEqual(
      expect.arrayContaining([
        "members_list",
        "members_cancel_invitation",
        "members_remove",
        "api_keys_revoke",
      ]),
    );
    expect(names).not.toContain("members_invite");
    expect(names).not.toContain("members_change_role");
    expect(names).not.toContain("api_keys_create");
    expect(names).not.toContain("deploy_keys_create");
    const hint = (name: string) =>
      tools.find((tool) => tool.tool.name === name)!.tool.annotations?.destructiveHint;
    // Every change is marked; only some also need `confirm`.
    expect(hint("members_list")).toBe(false);
    expect(hint("members_remove")).toBe(true);
  });
});

describe("keys and projects", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.resolveProjectTarget.mockResolvedValue({
      status: "found",
      target: { project: { id: "project-id" } },
    });
  });

  it("revokes an approved MCP connection when no API key has that id", async () => {
    mocks.revokeGatewayCredential.mockResolvedValue(false);
    mocks.revokeMcpOAuthGrant.mockResolvedValue(true);
    const key = "00000000-0000-4000-8000-000000000003";

    await expect(run(apiKeysRevoke, { project: "analytics", key, confirm: true })).resolves.toEqual(
      {
        revoked: true,
      },
    );
    expect(mocks.revokeMcpOAuthGrant).toHaveBeenCalledWith("project-id", key, {
      type: "user",
      userId: "user-id",
    });
  });

  it("answers the plan's project limit as PLAN_PROJECT_LIMIT", async () => {
    const { PlanLimitError, planLimitRefusal } = await import("@/lib/billing/plan-limits");
    const { PLAN_CATALOG } = await import("@/lib/billing/plan-catalog");
    const refusal = planLimitRefusal("projects", "beta", PLAN_CATALOG.beta, new Date());
    mocks.resolveProjectTarget.mockResolvedValueOnce({ status: "not-found" });
    mocks.provisionDeploymentTarget.mockRejectedValueOnce(new PlanLimitError(refusal));
    await expect(run(projectsCreate, { name: "Second", slug: "second" })).rejects.toMatchObject({
      code: "PLAN_PROJECT_LIMIT",
      message: refusal.message,
    });
  });

  it("refuses a project slug that already exists instead of returning it", async () => {
    expect(await code(run(projectsCreate, { name: "Analytics", slug: "analytics" }))).toBe(
      "PROJECT_EXISTS",
    );
    expect(mocks.provisionDeploymentTarget).not.toHaveBeenCalled();
  });
});

describe("managementTokens.revoke", () => {
  const own = "3f1d9c2e-5b4a-4c8d-9e7f-1a2b3c4d5e6f";
  const wider = "7d0c2c1e-3b8a-4f6e-9a51-2c4d6e8f0a1b";
  const revoke = (token: string, who: OperationActor) =>
    code(run(managementTokensRevoke, { token, confirm: true }, who));

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.revokeManagementToken.mockResolvedValue(true);
  });

  it("lets a project-limited token revoke itself, and no other token of its member's", async () => {
    const limited = tokenActor({ id: own, projectId: "project-id" });
    // The member's organisation-wide token stays out of a limited token's reach.
    expect(await revoke(wider, limited)).toBe("FORBIDDEN");
    expect(mocks.revokeManagementToken).not.toHaveBeenCalled();

    expect(await revoke(own, limited)).toBeNull();
    expect(mocks.revokeManagementToken).toHaveBeenCalledExactlyOnceWith({
      organizationId: "org",
      userId: "user-id",
      tokenId: own,
    });
  });

  it("lets an organisation-wide token revoke any of its member's own tokens, as before", async () => {
    expect(await revoke(wider, tokenActor({ id: own }))).toBeNull();
    expect(mocks.revokeManagementToken).toHaveBeenCalledWith({
      organizationId: "org",
      userId: "user-id",
      tokenId: wider,
    });
    // The store confines it to the caller's own tokens in this organisation.
    mocks.revokeManagementToken.mockResolvedValue(false);
    expect(await revoke(wider, tokenActor({ id: own }))).toBe("MANAGEMENT_TOKEN_NOT_FOUND");
  });

  it("needs cli:authorize, not a view capability", () => {
    expect(managementTokensRevoke.capability).toBe("cli:authorize");
  });

  it("refuses a role that can't sign the CLI in, before reaching the store", async () => {
    expect(await revoke(own, actor("bearer", { role: "analyst" }))).toBe("FORBIDDEN");
    expect(mocks.revokeManagementToken).not.toHaveBeenCalled();
  });

  it("refuses a token whose cap leaves out cli:authorize, even with workspace:view", async () => {
    const viewOnly = tokenActor({ id: own, capabilities: ["workspace:view"] });
    expect(await revoke(own, viewOnly)).toBe("FORBIDDEN");
    expect(mocks.revokeManagementToken).not.toHaveBeenCalled();
  });

  it("asks the store for the caller's own token only, so a Developer can't name another member's", async () => {
    // Another member's token id: the store matches on the caller's user id and finds nothing.
    mocks.revokeManagementToken.mockResolvedValue(false);
    const developer = actor("bearer", { role: "member" });
    expect(await revoke(wider, developer)).toBe("MANAGEMENT_TOKEN_NOT_FOUND");
    expect(mocks.revokeManagementToken).toHaveBeenCalledExactlyOnceWith({
      organizationId: "org",
      userId: "user-id",
      tokenId: wider,
    });
  });
});

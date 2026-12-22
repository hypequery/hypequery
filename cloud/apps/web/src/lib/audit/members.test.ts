import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ recordAuditEvent: vi.fn() }));
vi.mock("./store", () => ({ recordAuditEvent: mocks.recordAuditEvent }));

import { withAuditRequestActor } from "./actor";
import {
  auditInvitationCreated,
  auditMemberLeft,
  auditMemberRemoved,
  auditMemberRoleChanged,
  auditOrganizationUpdated,
} from "./members";

const organization = { id: "org-1" };
const member = { id: "member-1", userId: "user-2", role: "admin" };
const user = { id: "user-2", email: "bob@example.com" };

describe("member audit hooks", () => {
  beforeEach(() => {
    mocks.recordAuditEvent.mockReset().mockResolvedValue(undefined);
  });

  it("attributes a role change to the signed-in requester", async () => {
    await withAuditRequestActor("admin-1", () =>
      auditMemberRoleChanged({ member, previousRole: "member", user, organization }),
    );
    expect(mocks.recordAuditEvent).toHaveBeenCalledWith({
      organizationId: "org-1",
      actor: { type: "user", userId: "admin-1" },
      action: "member.role_changed",
      targetType: "member",
      targetId: "member-1",
      metadata: {
        userId: "user-2",
        email: "bob@example.com",
        previousRole: "member",
        role: "admin",
      },
    });
  });

  it("records the system when nobody signed in is known", async () => {
    await auditMemberRemoved({ member, user, organization });
    expect(mocks.recordAuditEvent.mock.calls[0]![0]).toMatchObject({
      action: "member.removed",
      actor: { type: "system" },
    });
  });

  it("uses the inviter for invitations", async () => {
    await auditInvitationCreated({
      invitation: { id: "invite-1", email: "new@example.com", role: "member" },
      inviter: { id: "admin-1" },
      organization,
    });
    expect(mocks.recordAuditEvent.mock.calls[0]![0]).toMatchObject({
      action: "member.invited",
      actor: { type: "user", userId: "admin-1" },
      targetId: "invite-1",
    });
  });

  it("names the management token or connector grant a member acted through", async () => {
    await withAuditRequestActor(
      { userId: "admin-1", via: "management-token", credentialId: "token-1" },
      () => auditMemberRemoved({ member, user, organization }),
    );
    await withAuditRequestActor(
      { userId: "admin-1", via: "connector", credentialId: "grant-1" },
      () =>
        auditInvitationCreated({
          invitation: { id: "invite-1", email: "new@example.com", role: "member" },
          inviter: { id: "admin-1" },
          organization,
        }),
    );
    const [removed, invited] = mocks.recordAuditEvent.mock.calls.map((call) => call[0]);
    expect(removed).toMatchObject({
      actor: { type: "user", userId: "admin-1", credentialId: "token-1" },
      metadata: { userId: "user-2", via: "management-token" },
    });
    expect(invited).toMatchObject({
      actor: { type: "user", userId: "admin-1", credentialId: "grant-1" },
      metadata: { email: "new@example.com", via: "connector" },
    });
  });

  it("records an organisation rename by whoever acted, through their token", async () => {
    await withAuditRequestActor(
      { userId: "admin-1", via: "management-token", credentialId: "token-1" },
      () =>
        auditOrganizationUpdated({
          organization: { id: "org-1", name: "Acme Inc", slug: "acme-inc" },
          user: { id: "admin-1" },
          member: { id: "member-9", userId: "admin-1", role: "admin" },
        }),
    );
    expect(mocks.recordAuditEvent).toHaveBeenCalledWith({
      organizationId: "org-1",
      actor: { type: "user", userId: "admin-1", credentialId: "token-1" },
      action: "organization.updated",
      targetType: "organization",
      targetId: "org-1",
      metadata: { name: "Acme Inc", slug: "acme-inc", via: "management-token" },
    });
    // From the dashboard: the signed-in member, no token.
    await auditOrganizationUpdated({
      organization: { id: "org-1", name: "Acme", slug: "acme" },
      user: { id: "owner-1" },
      member: { id: "member-1", userId: "owner-1", role: "owner" },
    });
    expect(mocks.recordAuditEvent.mock.calls[1]![0]).toMatchObject({
      actor: { type: "user", userId: "owner-1" },
      metadata: { name: "Acme", slug: "acme" },
    });
  });

  it("does not fail a committed member change when the audit write fails", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    mocks.recordAuditEvent.mockRejectedValue(new Error("down"));
    await expect(auditMemberRemoved({ member, user, organization })).resolves.toBeUndefined();
    expect(error).toHaveBeenCalled();
    error.mockRestore();
  });

  it("records leaving as the member's own action, even inside another request actor", async () => {
    await withAuditRequestActor("admin-1", () =>
      auditMemberLeft({ member: { ...member, organizationId: "org-1" }, user }),
    );
    expect(mocks.recordAuditEvent).toHaveBeenCalledWith({
      organizationId: "org-1",
      actor: { type: "user", userId: "user-2" },
      action: "member.left",
      targetType: "member",
      targetId: "member-1",
      metadata: { userId: "user-2", email: "bob@example.com", role: "admin" },
    });
  });
});

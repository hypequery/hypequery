import { auditActingFor, requestAuditActing, type AuditActing } from "./acting";
import { userActor, type AuditAction } from "./events";
import { recordAuditEvent } from "./store";

/**
 * Audit events for Better Auth's organization hooks. Better Auth has already
 * committed the change when these run and offers no transaction to join, so a
 * failed audit write is logged rather than failing a change that has happened.
 */

type Organization = { readonly id: string };
type Member = { readonly id: string; readonly userId: string; readonly role: string };
type User = { readonly id: string; readonly email?: string | null };
type Invitation = { readonly id: string; readonly email: string; readonly role?: string | null };

type Acting = AuditActing;
const requestActor = requestAuditActing;
const actorFor = auditActingFor;

async function record(
  organization: Organization,
  acting: Acting,
  action: AuditAction,
  target: { readonly type: "member" | "invitation" | "organization"; readonly id: string },
  metadata: Record<string, unknown>,
) {
  try {
    await recordAuditEvent({
      organizationId: organization.id,
      actor: acting.actor,
      action,
      targetType: target.type,
      targetId: target.id,
      metadata: acting.via ? { ...metadata, via: acting.via } : metadata,
    });
  } catch (error) {
    console.error("Could not record the organization audit event.", { action, error });
  }
}

export function auditMemberRoleChanged(data: {
  readonly member: Member;
  readonly previousRole: string;
  readonly user: User;
  readonly organization: Organization;
}) {
  return record(
    data.organization,
    requestActor(),
    "member.role_changed",
    { type: "member", id: data.member.id },
    {
      userId: data.member.userId,
      email: data.user.email ?? null,
      previousRole: data.previousRole,
      role: data.member.role,
    },
  );
}

export function auditMemberRemoved(data: {
  readonly member: Member;
  readonly user: User;
  readonly organization: Organization;
}) {
  return record(
    data.organization,
    requestActor(),
    "member.removed",
    { type: "member", id: data.member.id },
    { userId: data.member.userId, email: data.user.email ?? null, role: data.member.role },
  );
}

export function auditInvitationCreated(data: {
  readonly invitation: Invitation;
  readonly inviter: User;
  readonly organization: Organization;
}) {
  return record(
    data.organization,
    actorFor(data.inviter.id),
    "member.invited",
    { type: "invitation", id: data.invitation.id },
    { email: data.invitation.email, role: data.invitation.role ?? null },
  );
}

export function auditInvitationCanceled(data: {
  readonly invitation: Invitation;
  readonly cancelledBy: User;
  readonly organization: Organization;
}) {
  return record(
    data.organization,
    actorFor(data.cancelledBy.id),
    "member.invitation_canceled",
    { type: "invitation", id: data.invitation.id },
    { email: data.invitation.email, role: data.invitation.role ?? null },
  );
}

export function auditInvitationAccepted(data: {
  readonly invitation: Invitation;
  readonly member: Member;
  readonly user: User;
  readonly organization: Organization;
}) {
  return record(
    data.organization,
    { actor: userActor(data.user.id) },
    "member.joined",
    { type: "member", id: data.member.id },
    {
      userId: data.user.id,
      email: data.user.email ?? null,
      role: data.member.role,
      invitationId: data.invitation.id,
    },
  );
}

/**
 * Better Auth's `/organization/leave` deletes the membership without calling
 * any organization hook, so the auth `after` hook records it from the
 * endpoint's response. Leaving is always the member's own action.
 */
export function auditMemberLeft(data: {
  readonly member: Member & { readonly organizationId: string };
  readonly user?: User | null;
}) {
  return record(
    { id: data.member.organizationId },
    { actor: userActor(data.member.userId) },
    "member.left",
    { type: "member", id: data.member.id },
    { userId: data.member.userId, email: data.user?.email ?? null, role: data.member.role },
  );
}

/**
 * The organisation's name or slug changed, through Better Auth's
 * update endpoint from the dashboard or `organization.update`. Records the
 * values it now has; Better Auth passes no previous ones.
 */
export function auditOrganizationUpdated(data: {
  readonly organization: (Organization & { readonly name?: string; readonly slug?: string }) | null;
  readonly user: User;
  readonly member: Member & { readonly organizationId?: string };
}) {
  const id = data.organization?.id ?? data.member.organizationId;
  if (!id) return Promise.resolve();
  return record(
    { id },
    actorFor(data.user.id),
    "organization.updated",
    { type: "organization", id },
    { name: data.organization?.name ?? null, slug: data.organization?.slug ?? null },
  );
}

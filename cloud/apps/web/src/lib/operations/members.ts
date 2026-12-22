import { z } from "zod";

import { SLUG_PATTERN } from "@/lib/organizations/slug";
import { defineOperation, type OperationActor } from "./define";
import { OperationError } from "./errors";
import { auditActor } from "./utils/audit-actor";
import { record, removed } from "./utils/shapes";

/**
 * Members, invitations and the organisation's own settings (decision 0014 §4:
 * Admins only). Reads come from the tables the Members page reads. Changes go
 * through Better Auth's organization API as the calling member, whichever way they authenticated, so
 * its hooks (allowed roles, the invite domain policy, the audit log) apply
 * exactly as in the dashboard.
 */

/** The database, loaded when a handler runs, so reading the registry needs none. */
const dbModules = () => Promise.all([import("@/db"), import("@/db/schema"), import("drizzle-orm")]);

/**
 * Runs one Better Auth member change as the calling member: attributed in the
 * audit log, with Better Auth's refusals mapped to the operation errors.
 */
async function asMember<T>(actor: OperationActor, run: () => Promise<T>): Promise<T> {
  const [{ withAuditRequestActor }, { asActingMember }, { APIError }] = await Promise.all([
    import("@/lib/audit/actor"),
    import("@/lib/organizations/acting-member"),
    import("better-auth/api"),
  ]);
  try {
    return await withAuditRequestActor(auditActor(actor), () => asActingMember(actor, run));
  } catch (error) {
    if (error instanceof APIError) {
      const message = error.body?.message ?? error.message;
      if (error.status === "FORBIDDEN" || error.status === "UNAUTHORIZED") {
        throw new OperationError("FORBIDDEN", message);
      }
      if (error.status === "NOT_FOUND") throw new OperationError("MEMBER_NOT_FOUND", message);
      // The plan's seats, refused by the invitation hook in `auth.ts`.
      if (error.body?.code === "HQ_CLOUD_PLAN_SEAT_LIMIT") {
        throw new OperationError("PLAN_SEAT_LIMIT", message);
      }
      // Taken by another organisation after `organization.update` checked: the
      // same answer as that check, not a malformed-input one.
      if (error.body?.code === "ORGANIZATION_SLUG_ALREADY_TAKEN") {
        throw new OperationError("ORGANIZATION_SLUG_TAKEN", "That slug is taken.");
      }
      throw new OperationError("INVALID_INPUT", message);
    }
    throw error;
  }
}

/**
 * A member of the caller's own organisation, and what the caller may do to
 * them: the dashboard's rules, which Better Auth enforces too. Only an
 * Owner gives or takes the Owner role, and nobody changes or removes
 * themselves here (leaving keeps the last Owner from locking the organisation).
 */
async function targetMember(actor: OperationActor, memberId: string) {
  const [[{ db }, { member }, { and, eq }], { memberActions }] = await Promise.all([
    dbModules(),
    import("@/lib/organizations/member-management"),
  ]);
  const [target] = await db
    .select({ id: member.id, userId: member.userId, role: member.role })
    .from(member)
    .where(and(eq(member.id, memberId), eq(member.organizationId, actor.organizationId)))
    .limit(1);
  if (!target) {
    throw new OperationError("MEMBER_NOT_FOUND", "There is no member with that id here.");
  }
  if (target.userId === actor.userId) {
    throw new OperationError(
      "FORBIDDEN",
      "You can't change or remove yourself; leave the organisation in the dashboard instead.",
    );
  }
  return { target, actions: memberActions(actor, target) };
}

export const membersList = defineOperation({
  name: "members.list",
  summary: "List the organisation's members and pending invitations, with their roles.",
  scope: "organization",
  capability: "organization:manage",
  destructive: false,
  http: { method: "GET", path: "/org/members" },
  input: z.object({}),
  output: z.object({ members: z.array(record), invitations: z.array(record) }),
  errors: [],
  handler: async ({ actor }) => {
    const { listOrganizationMembers, listPendingInvitations } =
      await import("@/lib/organizations/member-queries");
    const [members, invitations] = await Promise.all([
      listOrganizationMembers(actor.organizationId),
      listPendingInvitations(actor.organizationId),
    ]);
    // The page also needs each member's user id; the operation has never returned it.
    return {
      members: members.map(({ id, name, email, role }) => ({ id, name, email, role })),
      invitations,
    };
  },
});

export const membersInvite = defineOperation({
  name: "members.invite",
  summary:
    "Invite someone by email as a Developer (member) or an Admin; they get an email to accept. The organisation's approved email domains apply.",
  scope: "organization",
  capability: "organization:manage",
  destructive: false,
  // It emails whichever address the caller gives. A new member can read every
  // customer's data and an Admin can add trust anchors, so inviting stays off
  // the connector, where injected text could choose the address
  // (connector/trust-anchors.test.ts).
  surfaces: { openWorld: true, connector: false },
  http: { method: "POST", path: "/org/members/invitations" },
  input: z.object({ email: z.string().email(), role: z.enum(["member", "admin"]) }),
  output: z.object({ invitation: record }),
  errors: ["PLAN_SEAT_LIMIT"],
  handler: async ({ actor }, input) => {
    const { auth } = await import("@/auth");
    const invitation = await asMember(actor, () =>
      auth.api.createInvitation({
        headers: new Headers(),
        body: { email: input.email, role: input.role, organizationId: actor.organizationId },
      }),
    );
    return { invitation };
  },
});

export const membersCancelInvitation = defineOperation({
  name: "members.cancelInvitation",
  summary: "Cancel a pending invitation.",
  scope: "organization",
  capability: "organization:manage",
  destructive: true,
  http: { method: "DELETE", path: "/org/members/invitations/{invitation}" },
  input: z.object({ invitation: z.string().min(1).max(128) }),
  output: z.object({ canceled: z.literal(true) }),
  errors: ["MEMBER_NOT_FOUND"],
  handler: async ({ actor }, input) => {
    // Better Auth authorizes against the invitation's own organisation; this
    // operation acts in the caller's, so an admin of two can't reach across.
    // It doesn't check the status either, so only a pending one gets that far:
    // an accepted or already canceled invitation reads as absent.
    const [{ db }, { invitation }, { and, eq }] = await dbModules();
    const [own] = await db
      .select({ id: invitation.id })
      .from(invitation)
      .where(
        and(
          eq(invitation.id, input.invitation),
          eq(invitation.organizationId, actor.organizationId),
          eq(invitation.status, "pending"),
        ),
      )
      .limit(1);
    if (!own) {
      throw new OperationError(
        "MEMBER_NOT_FOUND",
        "There is no pending invitation with that id here.",
      );
    }
    const { auth } = await import("@/auth");
    await asMember(actor, () =>
      auth.api.cancelInvitation({
        headers: new Headers(),
        body: { invitationId: input.invitation },
      }),
    );
    return { canceled: true as const };
  },
});

export const membersChangeRole = defineOperation({
  name: "members.changeRole",
  summary:
    "Change a member's role: member (Developer), admin or owner. Only an Owner gives or takes the Owner role.",
  scope: "organization",
  capability: "organization:manage",
  destructive: true,
  // A promotion is a new way into Admin, so role changes stay off the
  // connector (connector/trust-anchors.test.ts). Removing a member stays on it.
  surfaces: { connector: false },
  http: { method: "PATCH", path: "/org/members/{member}" },
  input: z.object({
    member: z.string().min(1).max(128),
    role: z.enum(["member", "admin", "owner"]),
  }),
  output: z.object({ member: record }),
  errors: ["MEMBER_NOT_FOUND"],
  handler: async ({ actor }, input) => {
    const { target, actions } = await targetMember(actor, input.member);
    if (!actions.canChangeRole || !actions.roles.includes(input.role)) {
      throw new OperationError(
        "FORBIDDEN",
        target.role === "owner" || input.role === "owner"
          ? "Only an Owner can give or take the Owner role."
          : "Your role can't give this member that role.",
      );
    }
    const { auth } = await import("@/auth");
    const member = await asMember(actor, () =>
      auth.api.updateMemberRole({
        headers: new Headers(),
        body: { memberId: target.id, role: input.role, organizationId: actor.organizationId },
      }),
    );
    return { member };
  },
});

export const membersRemove = defineOperation({
  name: "members.remove",
  summary:
    "Remove a member from the organisation. Their dashboard access ends and their own management tokens, CLI sign-ins and connector approvals are revoked; keys they created keep working until revoked.",
  scope: "organization",
  capability: "organization:manage",
  destructive: true,
  http: { method: "DELETE", path: "/org/members/{member}" },
  input: z.object({ member: z.string().min(1).max(128) }),
  output: removed,
  errors: ["MEMBER_NOT_FOUND"],
  handler: async ({ actor }, input) => {
    const { target, actions } = await targetMember(actor, input.member);
    if (!actions.canRemove) {
      throw new OperationError("FORBIDDEN", "Only an Owner can remove an Owner.");
    }
    const { auth } = await import("@/auth");
    await asMember(actor, () =>
      auth.api.removeMember({
        headers: new Headers(),
        body: { memberIdOrEmail: target.id, organizationId: actor.organizationId },
      }),
    );
    return { removed: true as const };
  },
});

export const organizationUpdate = defineOperation({
  name: "organization.update",
  summary:
    "Change the organisation's name or slug, as its settings in the dashboard do. Changing the slug needs confirm: true.",
  scope: "organization",
  capability: "organization:manage",
  // Renaming is routine; only a slug change asks first (handler).
  destructive: false,
  http: { method: "PATCH", path: "/org" },
  input: z.object({
    name: z.string().trim().min(2).max(100).optional().describe("The organisation's display name."),
    slug: z
      .string()
      .min(1)
      .max(64)
      .regex(SLUG_PATTERN, "Use lowercase letters, numbers and hyphens.")
      .optional()
      .describe("The organisation's slug, unique across hypequery."),
    confirm: z
      .boolean()
      .optional()
      .describe(
        "Required to change the slug, after the user agrees: the CLI, links and new projects' API addresses use the new one.",
      ),
  }),
  output: z.object({
    organization: z.object({ id: z.string(), name: z.string(), slug: z.string() }),
  }),
  errors: ["ORGANIZATION_SLUG_TAKEN", "CONFIRMATION_REQUIRED"],
  handler: async ({ actor }, input) => {
    if (input.name === undefined && input.slug === undefined) {
      throw new OperationError("INVALID_INPUT", "Give a new name, a new slug or both.", [
        { path: "(root)", message: "Give name or slug." },
      ]);
    }
    const [{ db }, { organization }, { and, eq, ne }] = await dbModules();
    const [current] = await db
      .select({ id: organization.id, name: organization.name, slug: organization.slug })
      .from(organization)
      .where(eq(organization.id, actor.organizationId))
      .limit(1);
    if (!current) throw new OperationError("FORBIDDEN", "The organisation is gone.");
    const renamesSlug = input.slug !== undefined && input.slug !== current.slug;
    if (renamesSlug && input.confirm !== true) {
      throw new OperationError(
        "CONFIRMATION_REQUIRED",
        `Changing the slug from "${current.slug}" to "${input.slug}" changes how the CLI, links and new projects' API addresses name the organisation; existing projects keep their API addresses.`,
      );
    }
    if (renamesSlug) {
      const [taken] = await db
        .select({ id: organization.id })
        .from(organization)
        .where(and(eq(organization.slug, input.slug!), ne(organization.id, actor.organizationId)))
        .limit(1);
      if (taken) {
        throw new OperationError("ORGANIZATION_SLUG_TAKEN", `The slug "${input.slug}" is taken.`);
      }
    }
    const data = {
      ...(input.name === undefined ? {} : { name: input.name }),
      ...(renamesSlug ? { slug: input.slug } : {}),
    };
    if (Object.keys(data).length === 0 || (data.name === current.name && !renamesSlug)) {
      return { organization: current };
    }
    // Through Better Auth as the member: its role check (organization:update)
    // and the audit hook run as for the dashboard.
    const { auth } = await import("@/auth");
    const updated = await asMember(actor, () =>
      auth.api.updateOrganization({
        headers: new Headers(),
        body: { organizationId: actor.organizationId, data },
      }),
    );
    return {
      organization: {
        id: actor.organizationId,
        name: updated?.name ?? data.name ?? current.name,
        slug: updated?.slug ?? data.slug ?? current.slug,
      },
    };
  },
});

const accessPolicy = z.object({
  inviteMode: z.enum(["any-email", "approved-domains"]),
  approvedDomains: z.array(z.string()),
});

export const orgAccessPolicyGet = defineOperation({
  name: "org.accessPolicy",
  summary: "Show who may be invited: any email, or only approved email domains.",
  scope: "organization",
  capability: "organization:manage",
  destructive: false,
  http: { method: "GET", path: "/org/access-policy" },
  input: z.object({}),
  output: z.object({ policy: accessPolicy }),
  errors: [],
  handler: async ({ actor }) => {
    const { readOrganizationAccessPolicy } =
      await import("@/lib/organizations/access-policy-service");
    return { policy: await readOrganizationAccessPolicy(actor.organizationId) };
  },
});

export const orgAccessPolicySet = defineOperation({
  name: "org.setAccessPolicy",
  summary: "Choose who may be invited: any email, or only approved email domains.",
  scope: "organization",
  capability: "organization:manage",
  destructive: false,
  // Widening it lets anyone be invited, so it stays off the connector with
  // inviting (connector/trust-anchors.test.ts).
  surfaces: { connector: false },
  http: { method: "PUT", path: "/org/access-policy" },
  input: accessPolicy,
  output: z.object({ policy: accessPolicy }),
  errors: [],
  handler: async ({ actor }, input) => {
    const { saveOrganizationAccessPolicy } =
      await import("@/lib/organizations/access-policy-service");
    const saved = await saveOrganizationAccessPolicy(actor.organizationId, input);
    if (saved.status === "no-domains") {
      throw new OperationError("INVALID_INPUT", "Add at least one approved domain.", [
        { path: "approvedDomains", message: "At least one valid domain." },
      ]);
    }
    return { policy: saved.policy };
  },
});

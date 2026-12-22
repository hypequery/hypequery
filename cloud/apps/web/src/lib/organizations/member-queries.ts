import { and, eq } from "drizzle-orm";

import { db } from "@/db";
import { invitation, member, user } from "@/db/schema";

/**
 * What the Members page and `members.list` read. Server only: the page's
 * client components import `member-management.ts`, so these stay apart.
 */

/** The organisation's members, with their user's name and email. */
export function listOrganizationMembers(organizationId: string) {
  return db
    .select({
      id: member.id,
      userId: member.userId,
      name: user.name,
      email: user.email,
      role: member.role,
    })
    .from(member)
    .innerJoin(user, eq(member.userId, user.id))
    .where(eq(member.organizationId, organizationId));
}

/** Invitations nobody has accepted or canceled yet. */
export function listPendingInvitations(organizationId: string) {
  return db
    .select({
      id: invitation.id,
      email: invitation.email,
      role: invitation.role,
      expiresAt: invitation.expiresAt,
    })
    .from(invitation)
    .where(and(eq(invitation.organizationId, organizationId), eq(invitation.status, "pending")));
}

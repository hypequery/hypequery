import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";

/**
 * Member and organisation changes without a browser session.
 *
 * Better Auth's organization endpoints (invite, cancel an invitation, change a
 * role, remove a member, and update the organisation's name and
 * slug) authorize against the request's session. A registry operation called
 * with a management token or through the connector has already authenticated
 * the member another way, so it runs the same endpoint through `auth.api` with
 * a session object for that member, held only in this request's async
 * context. Nothing is written to the session table and no token leaves the
 * process: the auth `before` hook hands the session to these five endpoints
 * alone, so every Better Auth check and organization hook (the role rules, the
 * invite domain policy, the audit log) runs exactly as it does for the
 * dashboard. Deleting or leaving the organisation is deliberately not here.
 */

export const ACTING_MEMBER_PATHS: ReadonlySet<string> = new Set([
  "/organization/invite-member",
  "/organization/cancel-invitation",
  "/organization/update-member-role",
  "/organization/remove-member",
  // Organisation settings (name and slug), as `organization.update`.
  "/organization/update",
]);

/** The shape Better Auth's session middleware returns. */
export type ActingMemberSession = {
  readonly session: {
    readonly id: string;
    readonly token: string;
    readonly userId: string;
    readonly activeOrganizationId: string;
    readonly createdAt: Date;
    readonly updatedAt: Date;
    readonly expiresAt: Date;
    readonly ipAddress: null;
    readonly userAgent: null;
  };
  readonly user: { readonly id: string } & Record<string, unknown>;
};

const acting = new AsyncLocalStorage<ActingMemberSession>();

/** For the auth `before` hook: the acting member's session, only on an acting-member endpoint. */
export function actingMemberSession(path: string | undefined): ActingMemberSession | null {
  if (!path || !ACTING_MEMBER_PATHS.has(path)) return null;
  return acting.getStore() ?? null;
}

/**
 * Runs `callback` (one `auth.api` call to an acting-member endpoint) as `member`. The caller
 * must already have authenticated them and checked their live role.
 */
export async function asActingMember<T>(
  member: { readonly userId: string; readonly organizationId: string },
  callback: () => Promise<T>,
): Promise<T> {
  const { auth } = await import("@/auth");
  const context = await auth.$context;
  const user = await context.internalAdapter.findUserById(member.userId);
  if (!user) throw new Error("The acting member's user no longer exists.");
  const now = new Date();
  return acting.run(
    {
      session: {
        // Never stored or sent anywhere; Better Auth only reads the user and organisation.
        id: `acting-${randomUUID()}`,
        token: `acting-${randomUUID()}`,
        userId: user.id,
        activeOrganizationId: member.organizationId,
        createdAt: now,
        updatedAt: now,
        expiresAt: new Date(now.getTime() + 60_000),
        ipAddress: null,
        userAgent: null,
      },
      user,
    },
    callback,
  );
}

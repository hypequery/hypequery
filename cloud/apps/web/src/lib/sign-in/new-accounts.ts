import { randomUUID } from "node:crypto";
import { APIError } from "better-auth/api";
import { and, eq, gt, sql } from "drizzle-orm";

import { db } from "@/db";
import { invitation, member, organization, user } from "@/db/schema";
import type { SignInConfig } from "./config";
import { SIGNUP_DISABLED, SIGNUP_DISABLED_MESSAGE } from "./refusals";

export type NewAccountStore = {
  hasAnyUser(): Promise<boolean>;
  hasPendingInvitation(email: string, now: Date): Promise<boolean>;
};

const databaseStore: NewAccountStore = {
  async hasAnyUser() {
    const rows = await db.select({ id: user.id }).from(user).limit(1);
    return rows.length > 0;
  },
  async hasPendingInvitation(email, now) {
    const rows = await db
      .select({ id: invitation.id })
      .from(invitation)
      .where(
        and(
          sql`lower(${invitation.email}) = ${email}`,
          eq(invitation.status, "pending"),
          gt(invitation.expiresAt, now),
        ),
      )
      .limit(1);
    return rows.length > 0;
  },
};

/**
 * `AUTH_DISABLE_SIGNUP` (decision 0034 §9): a self-hosted instance where an
 * account is made only for someone an admin invited. The first account on an
 * empty instance is always let in, or nobody could invite anyone.
 *
 * Better Auth's `databaseHooks.user.create.before`, for every sign-in method.
 */
export async function admitNewAccount(
  account: { readonly email: string },
  config: Pick<SignInConfig, "signUpDisabled">,
  store: NewAccountStore = databaseStore,
  now: Date = new Date(),
): Promise<void> {
  if (!config.signUpDisabled) return;
  if (!(await store.hasAnyUser())) return;
  if (await store.hasPendingInvitation(account.email.trim().toLowerCase(), now)) return;
  throw new APIError("FORBIDDEN", { code: SIGNUP_DISABLED, message: SIGNUP_DISABLED_MESSAGE });
}

export type DefaultOrganizationStore = {
  organizationExists(id: string): Promise<boolean>;
  memberCount(organizationId: string): Promise<number>;
  addMember(input: { organizationId: string; userId: string; role: string }): Promise<void>;
};

const defaultOrganizationStore: DefaultOrganizationStore = {
  async organizationExists(id) {
    const rows = await db
      .select({ id: organization.id })
      .from(organization)
      .where(eq(organization.id, id))
      .limit(1);
    return rows.length > 0;
  },
  async memberCount(organizationId) {
    const [row] = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(member)
      .where(eq(member.organizationId, organizationId));
    return row?.count ?? 0;
  },
  async addMember({ organizationId, userId, role }) {
    await db
      .insert(member)
      .values({ id: randomUUID(), organizationId, userId, role, createdAt: new Date() });
  },
};

/**
 * `HYPEQUERY_DEFAULT_ORG_ID` (decision 0034 §9): every new account joins one
 * organisation, so a team's instance needs no invitations. Its first member
 * is the Owner; everyone after takes `HYPEQUERY_DEFAULT_ORG_ROLE`.
 *
 * Better Auth's `databaseHooks.user.create.after`. It never fails the
 * sign-up: an account without the membership can still be invited.
 */
export async function joinDefaultOrganization(
  account: { readonly id: string },
  config: Pick<SignInConfig, "defaultOrganization">,
  store: DefaultOrganizationStore = defaultOrganizationStore,
): Promise<"joined" | "skipped"> {
  const target = config.defaultOrganization;
  if (!target) return "skipped";
  try {
    if (!(await store.organizationExists(target.id))) {
      console.warn("The default organisation doesn't exist, so the new account joined nothing.", {
        code: "HQ_DEFAULT_ORG_MISSING",
      });
      return "skipped";
    }
    const first = (await store.memberCount(target.id)) === 0;
    await store.addMember({
      organizationId: target.id,
      userId: account.id,
      role: first ? "owner" : target.role,
    });
    return "joined";
  } catch (error) {
    console.error("The new account could not join the default organisation.", {
      code: "HQ_DEFAULT_ORG_JOIN_FAILED",
      ...(error instanceof Error ? { name: error.name } : {}),
    });
    return "skipped";
  }
}

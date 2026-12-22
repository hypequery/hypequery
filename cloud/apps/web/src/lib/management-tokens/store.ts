import { and, desc, eq, gt, isNull, sql, type SQL } from "drizzle-orm";

import { db } from "@/db";
import { managementToken, member, organization, projects } from "@/db/schema";
import { userActor, type AuditActor } from "@/lib/audit/events";
import { atomically, auditEventValues, revokedInThisWrite } from "@/lib/audit/store";
import { canAuthorizeCli } from "./policy";
import { managementTokenAuditInsert } from "./audit";
import {
  MANAGEMENT_TOKEN_TTL_MS,
  capabilityCapFor,
  hashManagementToken,
  isManagementToken,
  issueManagementToken,
} from "./token";

/**
 * The management token store. Writes are single statements (Neon's
 * HTTP driver has no interactive transactions): issuing checks membership,
 * role and project in the insert itself, and each write's audit event is
 * batched with it.
 */

/** `eval` is a staging eval organisation's token (0019 §11), never issued elsewhere. */
export type ManagementTokenVia = "cli" | "device" | "eval";

export class ManagementTokenRefusedError extends Error {}

export type IssuedManagementTokenRecord = {
  readonly id: string;
  readonly token: string;
  readonly tokenPrefix: string;
  readonly organizationId: string;
  readonly projectId: string | null;
  readonly capabilities: readonly string[] | null;
  /** The member's role the token was capped against, read when it was issued. */
  readonly role: string;
  readonly expiresAt: Date;
  readonly createdAt: Date;
};

/** The audit event for a token write, scoped from the stored token row. */
function tokenAuditEvent(input: {
  readonly tokenId: string;
  readonly actor: AuditActor;
  readonly action: "api_key.created" | "api_key.revoked";
  readonly metadata: Record<string, unknown>;
  readonly createdAt: Date;
  readonly onlyIf: SQL;
}): SQL {
  return managementTokenAuditInsert({
    audit: auditEventValues({
      organizationId: "",
      actor: input.actor,
      action: input.action,
      targetType: "management_token",
      targetId: input.tokenId,
      metadata: input.metadata,
      createdAt: input.createdAt,
    }),
    where: sql`t.id = ${input.tokenId} AND ${input.onlyIf}`,
    perRow: false,
  });
}

/**
 * The role a member would be issued a token under and the cap it gets, or
 * `ManagementTokenRefusedError`. Sign-in checks this before spending anything
 * it can't get back; `createManagementToken` checks it again as it issues.
 */
export async function checkManagementTokenRequest(input: {
  readonly userId: string;
  readonly organizationId: string;
  readonly capabilities?: readonly string[] | null;
}): Promise<{ readonly role: string; readonly cap: string[] | null }> {
  const role = await currentRole(input.organizationId, input.userId);
  if (!role) throw new ManagementTokenRefusedError("Not a member of this organisation.");
  // Checked again at issue, not only when the browser approved: a member
  // demoted between approval and exchange gets no token.
  if (!canAuthorizeCli(role)) {
    throw new ManagementTokenRefusedError("Your role can no longer sign in to the CLI.");
  }
  try {
    return { role, cap: capabilityCapFor(role, input.capabilities) };
  } catch (error) {
    throw new ManagementTokenRefusedError((error as Error).message);
  }
}

/**
 * Issues a token for a member, capped at or below their current role. The
 * insert only happens while the user is still a member with the role the cap
 * was checked against, and only for a project in the same organisation.
 * Creating one is CLI or device sign-in only; it is never an
 * operation, so no connector tool can return one (decision 0019 §3).
 */
export async function createManagementToken(input: {
  readonly userId: string;
  readonly organizationId: string;
  readonly projectId?: string | null;
  readonly label: string;
  readonly createdVia: ManagementTokenVia;
  readonly capabilities?: readonly string[] | null;
  readonly ttlMs?: number;
  readonly now?: Date;
  /** Extra audit metadata, such as the device sign-in that approved it. */
  readonly auditMetadata?: Readonly<Record<string, string>>;
}): Promise<IssuedManagementTokenRecord> {
  const now = input.now ?? new Date();
  const { role, cap } = await checkManagementTokenRequest(input);

  const issued = issueManagementToken();
  const id = crypto.randomUUID();
  const projectId = input.projectId ?? null;
  const expiresAt = new Date(now.getTime() + (input.ttlMs ?? MANAGEMENT_TOKEN_TTL_MS));
  const capArray =
    cap === null
      ? sql`NULL::text[]`
      : sql`ARRAY[${sql.join(
          cap.map((c) => sql`${c}`),
          sql`, `,
        )}]::text[]`;
  const inserted = await atomically((executor) => [
    executor.execute(sql`
      INSERT INTO management_token (
        id, user_id, organization_id, project_id, label, created_via, capabilities,
        hashed_token, token_prefix, expires_at, created_at
      )
      SELECT ${id}, m.user_id, m.organization_id, ${projectId}::text, ${input.label},
        ${input.createdVia}, ${capArray}, ${issued.hashedToken}, ${issued.tokenPrefix},
        ${expiresAt.toISOString()}::timestamptz, ${now.toISOString()}::timestamptz
      FROM member m
      WHERE m.organization_id = ${input.organizationId}
        AND m.user_id = ${input.userId}
        AND m.role = ${role}
        AND (${projectId}::text IS NULL OR EXISTS (
          SELECT 1 FROM project p
          WHERE p.id = ${projectId}::text AND p.organization_id = m.organization_id
        ))
      RETURNING id
    `),
    executor.execute(
      tokenAuditEvent({
        tokenId: id,
        actor: userActor(input.userId),
        action: "api_key.created",
        metadata: {
          ...input.auditMetadata,
          kind: "management",
          // Null is the member's own role (no cap); an empty list is a token that can do nothing.
          capabilities: cap,
          expiresAt: expiresAt.toISOString(),
        },
        createdAt: now,
        onlyIf: sql`TRUE`,
      }),
    ),
  ]);
  const rows = (inserted as unknown as { rows: unknown[] }).rows;
  if (rows.length !== 1) {
    throw new ManagementTokenRefusedError(
      "The membership changed, or the project isn't in this organisation.",
    );
  }
  return {
    id,
    token: issued.token,
    tokenPrefix: issued.tokenPrefix,
    organizationId: input.organizationId,
    projectId,
    capabilities: cap,
    role,
    expiresAt,
    createdAt: now,
  };
}

/** A member's role in an organisation now, or null when they aren't one. */
export async function currentRole(organizationId: string, userId: string): Promise<string | null> {
  const [row] = await db
    .select({ role: member.role })
    .from(member)
    .where(and(eq(member.organizationId, organizationId), eq(member.userId, userId)))
    .limit(1);
  return row?.role ?? null;
}

/** A project of this organisation by slug, for limiting a token to it. */
export async function findProjectBySlug(
  organizationId: string,
  slug: string,
): Promise<{ readonly id: string; readonly slug: string } | null> {
  const [row] = await db
    .select({ id: projects.id, slug: projects.slug })
    .from(projects)
    .where(and(eq(projects.organizationId, organizationId), eq(projects.slug, slug)))
    .limit(1);
  return row ?? null;
}

export type AuthenticatedManagementToken = {
  readonly tokenId: string;
  readonly userId: string;
  readonly organizationId: string;
  readonly organizationSlug: string;
  /** The user's role now, read on this call. */
  readonly role: string;
  readonly projectId: string | null;
  readonly capabilities: readonly string[] | null;
};

/**
 * Resolves a presented token to its user, organisation and live role in one
 * statement, recording the use. Null for an unknown, revoked or expired
 * token, or while its user is not a member: removal stops it on the very
 * next call, and a demotion narrows it because the role is read here.
 * Removal does not revoke it here, so it would work again if the member were
 * re-added before it expires; revoking on removal is not built yet.
 */
export async function authenticateManagementToken(
  token: string,
  now = new Date(),
): Promise<AuthenticatedManagementToken | null> {
  if (!isManagementToken(token)) return null;
  const rows = await db
    .update(managementToken)
    .set({ lastUsedAt: now })
    .from(member)
    .innerJoin(organization, eq(organization.id, member.organizationId))
    .where(
      and(
        eq(managementToken.hashedToken, hashManagementToken(token)),
        isNull(managementToken.revokedAt),
        gt(managementToken.expiresAt, now),
        eq(member.organizationId, managementToken.organizationId),
        eq(member.userId, managementToken.userId),
      ),
    )
    .returning({
      tokenId: managementToken.id,
      userId: managementToken.userId,
      organizationId: managementToken.organizationId,
      organizationSlug: organization.slug,
      role: member.role,
      projectId: managementToken.projectId,
      capabilities: managementToken.capabilities,
    });
  return rows[0] ?? null;
}

export type ManagementTokenView = {
  readonly id: string;
  readonly label: string;
  readonly tokenPrefix: string;
  readonly createdVia: string;
  readonly project: string | null;
  readonly capabilities: readonly string[] | null;
  readonly createdAt: Date;
  readonly expiresAt: Date;
  readonly lastUsedAt: Date | null;
  readonly revokedAt: Date | null;
};

/** A member's own tokens in one organisation, newest first. Never the digest. */
export async function listManagementTokens(
  organizationId: string,
  userId: string,
): Promise<ManagementTokenView[]> {
  return db
    .select({
      id: managementToken.id,
      label: managementToken.label,
      tokenPrefix: managementToken.tokenPrefix,
      createdVia: managementToken.createdVia,
      project: projects.slug,
      capabilities: managementToken.capabilities,
      createdAt: managementToken.createdAt,
      expiresAt: managementToken.expiresAt,
      lastUsedAt: managementToken.lastUsedAt,
      revokedAt: managementToken.revokedAt,
    })
    .from(managementToken)
    .leftJoin(projects, eq(projects.id, managementToken.projectId))
    .where(
      and(eq(managementToken.organizationId, organizationId), eq(managementToken.userId, userId)),
    )
    .orderBy(desc(managementToken.createdAt));
}

/**
 * Revokes one of a member's own tokens, with its audit event in the same
 * batch. False when it isn't theirs in this organisation or is already revoked.
 */
export async function revokeManagementToken(input: {
  readonly organizationId: string;
  readonly userId: string;
  readonly tokenId: string;
  readonly now?: Date;
}): Promise<boolean> {
  const now = input.now ?? new Date();
  const revoked = await atomically((executor) => [
    executor
      .update(managementToken)
      .set({ revokedAt: now })
      .where(
        and(
          eq(managementToken.id, input.tokenId),
          eq(managementToken.organizationId, input.organizationId),
          eq(managementToken.userId, input.userId),
          isNull(managementToken.revokedAt),
        ),
      )
      .returning({ id: managementToken.id }),
    executor.execute(
      tokenAuditEvent({
        tokenId: input.tokenId,
        actor: userActor(input.userId),
        action: "api_key.revoked",
        metadata: { kind: "management" },
        createdAt: now,
        // Only when the update above revoked it, not an earlier revocation.
        onlyIf: revokedInThisWrite(
          managementToken,
          and(
            eq(managementToken.id, input.tokenId),
            eq(managementToken.organizationId, input.organizationId),
            eq(managementToken.userId, input.userId),
          ),
          now,
        ),
      }),
    ),
  ]);
  return revoked.length > 0;
}

/**
 * Revokes a user's earlier CLI sign-in tokens for the same organisation and
 * project limit, keeping `keepTokenId`: signing in again replaces the last
 * sign-in, as it does for the `hqdp_` deploy credential, so a token left on an
 * old machine doesn't stay valid for the rest of its 30 days.
 */
export async function revokePriorCliManagementTokens(input: {
  readonly organizationId: string;
  readonly userId: string;
  readonly projectId: string | null;
  readonly keepTokenId: string;
  readonly now?: Date;
}) {
  const now = input.now ?? new Date();
  const prior = await db
    .select({ id: managementToken.id })
    .from(managementToken)
    .where(
      and(
        eq(managementToken.organizationId, input.organizationId),
        eq(managementToken.userId, input.userId),
        eq(managementToken.createdVia, "cli"),
        input.projectId === null
          ? isNull(managementToken.projectId)
          : eq(managementToken.projectId, input.projectId),
        isNull(managementToken.revokedAt),
        sql`${managementToken.id} <> ${input.keepTokenId}`,
      ),
    );
  await Promise.all(
    prior.map(({ id }) =>
      revokeManagementToken({
        organizationId: input.organizationId,
        userId: input.userId,
        tokenId: id,
        now,
      }),
    ),
  );
}

/** Revokes the token presented as a bearer (CLI sign-out), as its user's own action. */
export async function revokeManagementTokenByValue(token: string, now = new Date()) {
  if (!isManagementToken(token)) return false;
  const [row] = await db
    .select({
      id: managementToken.id,
      organizationId: managementToken.organizationId,
      userId: managementToken.userId,
    })
    .from(managementToken)
    .where(
      and(
        eq(managementToken.hashedToken, hashManagementToken(token)),
        isNull(managementToken.revokedAt),
      ),
    )
    .limit(1);
  if (!row) return false;
  return revokeManagementToken({ ...row, tokenId: row.id, now });
}

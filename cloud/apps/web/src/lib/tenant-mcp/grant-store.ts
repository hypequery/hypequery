import type { ProtocolDeploymentReleaseTarget } from "@hypequery/protocol";
import { and, asc, desc, eq, gt, inArray, isNull, lt, or, sql, type SQL } from "drizzle-orm";
import { db } from "@/db";
import {
  embedJwtIssuers,
  embedOidcClients,
  embedPermissionSets,
  embedTenants,
  projects,
  tenantMcpGrants,
  tenantMcpTokens,
  type TenantMcpAudience,
} from "@/db/schema";
import { SYSTEM_ACTOR, type AuditActor } from "@/lib/audit/events";
import { atomically, auditEventForProject, revokedInThisWrite } from "@/lib/audit/store";
import type { EmbedConstraint } from "@/lib/embed-tokens/constraints";
import type { EncryptedSecretPayload } from "@/lib/secrets/cipher";
import { protocolNameOfTarget } from "@/lib/projects/protocol-target";
import type { TenantMcpTokenScope } from "./authorization-store";
import { hashTenantMcpSecret, issueTenantMcpSecret } from "./tokens";

/** Grants of the token endpoint asking, and none of the other's. */
function grantsOf(scope: TenantMcpTokenScope) {
  return scope.audience === "app"
    ? eq(tenantMcpGrants.audience, "app")
    : and(
        eq(tenantMcpGrants.audience, "customer_origin"),
        eq(tenantMcpGrants.projectId, scope.projectId),
      );
}

/** MCP access tokens are short-lived: revocation needs no denylist beyond the grant. */
export const TENANT_MCP_ACCESS_TTL_MS = 10 * 60 * 1_000;
/** A refresh token unused this long expires; each use rotates it. */
export const TENANT_MCP_REFRESH_TTL_MS = 30 * 24 * 60 * 60 * 1_000;
/**
 * Without a refresh token from the customer's provider to renew against, the
 * user signs in there again this long after they last did.
 */
export const TENANT_MCP_REAUTHENTICATE_AFTER_MS = 12 * 60 * 60 * 1_000;
/** Last-used is a list column, not an audit trail; once a minute is precise enough. */
const LAST_USED_RESOLUTION_MS = 60 * 1_000;

export type TenantMcpRevocationReason =
  | "admin"
  | "tenant-disabled"
  | "provider-refused"
  | "provider-changed"
  | "claims-changed"
  /** Audit only: removing OIDC sign-in deletes its grants rather than revoking them. */
  | "sign-in-removed";

export type NewTenantMcpGrant = {
  readonly projectId: string;
  readonly oidcClientId: string;
  readonly issuer: string;
  readonly subject: string;
  readonly subjectLabel: string | null;
  readonly tenantKey: string;
  readonly permissionSetId: string;
  readonly constraints: readonly EmbedConstraint[];
  readonly clientId: string;
  readonly clientName: string;
  readonly upstreamRefreshToken: EncryptedSecretPayload | null;
  /** Where its tokens are accepted; the customer origin unless the app started it. */
  readonly audience?: TenantMcpAudience;
};

/**
 * Records a completed sign-in as the grant for (project, issuer, subject,
 * tenant, permission set, client). Signing in again renews the same grant,
 * and brings back one that was revoked: the customer's provider has just
 * vouched for the user again, though none of its earlier tokens. Audited
 * before any token exists.
 */
export async function upsertTenantMcpGrant(grant: NewTenantMcpGrant, now = new Date()) {
  const audience = grant.audience ?? "customer_origin";
  // A revoked grant issues nothing (`issueTenantMcpTokens`), so this only
  // catches tokens left live on one by an older revocation; the sign-in
  // below starts a new family either way.
  await db.execute(sql`
    UPDATE tenant_mcp_token SET revoked_at = ${now.toISOString()}::timestamptz
    WHERE revoked_at IS NULL AND grant_id IN (
      SELECT id FROM tenant_mcp_grant
      WHERE project_id = ${grant.projectId} AND issuer = ${grant.issuer}
        AND subject = ${grant.subject} AND tenant_key = ${grant.tenantKey}
        AND permission_set_id = ${grant.permissionSetId} AND client_id = ${grant.clientId}
        AND audience = ${audience} AND revoked_at IS NOT NULL
    )
  `);
  const [row] = await db
    .insert(tenantMcpGrants)
    .values({
      ...grant,
      audience,
      constraints: [...grant.constraints],
      authenticatedAt: now,
    })
    .onConflictDoUpdate({
      target: [
        tenantMcpGrants.projectId,
        tenantMcpGrants.issuer,
        tenantMcpGrants.subject,
        tenantMcpGrants.tenantKey,
        tenantMcpGrants.permissionSetId,
        tenantMcpGrants.clientId,
        tenantMcpGrants.audience,
      ],
      set: {
        oidcClientId: grant.oidcClientId,
        subjectLabel: grant.subjectLabel,
        constraints: [...grant.constraints],
        clientName: grant.clientName,
        upstreamRefreshToken: grant.upstreamRefreshToken,
        authenticatedAt: now,
        revokedAt: null,
        revokedReason: null,
      },
    })
    .returning({ id: tenantMcpGrants.id, inserted: sql<boolean>`(xmax = 0)` });
  await db.execute(
    auditEventForProject({
      projectId: grant.projectId,
      actor: SYSTEM_ACTOR,
      action: "tenant_mcp.grant_created",
      targetType: "tenant_mcp_grant",
      targetId: row!.id,
      // The tenant and client, never the end user's subject.
      metadata: {
        tenantKey: grant.tenantKey,
        clientName: grant.clientName,
        renewed: !row!.inserted,
        ...(grant.audience === "app" ? { via: "hypequery-app" } : {}),
      },
      createdAt: now,
    }),
  );
  return row!.id;
}

/**
 * A new access and refresh token for a live grant: a new family, or the next
 * in `parent`'s family when a refresh token was just rotated. Null, issuing
 * nothing, once the grant or `parent` is revoked, so a revocation that lands
 * mid-refresh is never undone by the tokens that refresh was about to hand out.
 *
 * The grant and parent are locked for share: a revocation either waits for
 * this insert and then sweeps its tokens too (`revokeGrants`,
 * `revokeTenantMcpTokenFamily`), or commits first and this re-reads it revoked.
 */
export async function issueTenantMcpTokens(
  grantId: string,
  parent: { readonly familyId: string; readonly tokenId: string } | null = null,
  now = new Date(),
) {
  const familyId = parent?.familyId ?? crypto.randomUUID();
  const access = issueTenantMcpSecret("access");
  const refresh = issueTenantMcpSecret("refresh");
  const accessExpiresAt = new Date(now.getTime() + TENANT_MCP_ACCESS_TTL_MS).toISOString();
  const refreshExpiresAt = new Date(now.getTime() + TENANT_MCP_REFRESH_TTL_MS).toISOString();
  const inserted = await db.execute(sql`
    INSERT INTO tenant_mcp_token (id, grant_id, family_id, kind, hashed_token, expires_at)
    SELECT v.id, g.id, ${familyId}, v.kind, v.hashed_token, v.expires_at
    FROM tenant_mcp_grant g
    ${
      parent
        ? sql`JOIN tenant_mcp_token p ON p.id = ${parent.tokenId} AND p.grant_id = g.id
            AND p.family_id = ${familyId} AND p.revoked_at IS NULL`
        : sql``
    }
    CROSS JOIN (VALUES
      (${crypto.randomUUID()}, 'access', ${access.hash}, ${accessExpiresAt}::timestamptz),
      (${crypto.randomUUID()}, 'refresh', ${refresh.hash}, ${refreshExpiresAt}::timestamptz)
    ) AS v(id, kind, hashed_token, expires_at)
    WHERE g.id = ${grantId} AND g.revoked_at IS NULL
    FOR SHARE OF g${parent ? sql`, p` : sql``}
    RETURNING id
  `);
  if ((inserted as unknown as { rows: unknown[] }).rows.length === 0) return null;
  return {
    accessToken: access.secret,
    refreshToken: refresh.secret,
    expiresIn: Math.floor(TENANT_MCP_ACCESS_TTL_MS / 1_000),
  };
}

const grantColumns = {
  grantId: tenantMcpGrants.id,
  projectId: tenantMcpGrants.projectId,
  oidcClientId: tenantMcpGrants.oidcClientId,
  issuer: tenantMcpGrants.issuer,
  subject: tenantMcpGrants.subject,
  tenantKey: tenantMcpGrants.tenantKey,
  permissionSetId: tenantMcpGrants.permissionSetId,
  constraints: tenantMcpGrants.constraints,
  clientId: tenantMcpGrants.clientId,
};

/**
 * Where an access token is being presented: a customer origin, whose project
 * the target names, or the hypequery app's `/mcp`, whose URL names
 * none, so the project comes from the grant.
 */
type AccessTokenBinding =
  | { readonly audience: "customer_origin"; readonly protocolName: string }
  | { readonly audience: "app" };

/**
 * The grant behind a presented access token, or null. One query checks
 * everything stored: the token is live and an access token, its grant is
 * live and was issued for this audience (and, on a customer origin, for its
 * project), and the OIDC sign-in and JWT issuer it relies on still exist for
 * the grant's issuer. The credential, tenant and permission set are checked
 * live by the caller.
 */
async function accessTokenGrant(token: string, now: Date, bind: AccessTokenBinding) {
  const [row] = await db
    .select({
      ...grantColumns,
      credentialId: embedJwtIssuers.credentialId,
      protocolName: projects.protocolName,
    })
    .from(tenantMcpTokens)
    .innerJoin(tenantMcpGrants, eq(tenantMcpGrants.id, tenantMcpTokens.grantId))
    .innerJoin(
      embedOidcClients,
      and(
        eq(embedOidcClients.id, tenantMcpGrants.oidcClientId),
        eq(embedOidcClients.projectId, tenantMcpGrants.projectId),
        eq(embedOidcClients.issuer, tenantMcpGrants.issuer),
      ),
    )
    .innerJoin(
      embedJwtIssuers,
      and(
        eq(embedJwtIssuers.id, embedOidcClients.jwtIssuerId),
        eq(embedJwtIssuers.projectId, tenantMcpGrants.projectId),
      ),
    )
    .innerJoin(projects, eq(projects.id, tenantMcpGrants.projectId))
    .where(
      and(
        eq(tenantMcpTokens.hashedToken, hashTenantMcpSecret("access", token)),
        eq(tenantMcpTokens.kind, "access"),
        isNull(tenantMcpTokens.revokedAt),
        gt(tenantMcpTokens.expiresAt, now),
        isNull(tenantMcpGrants.revokedAt),
        bind.audience === "customer_origin"
          ? // Only the customer origin's own sign-ins, and only for its project.
            and(
              eq(tenantMcpGrants.audience, "customer_origin"),
              eq(projects.protocolName, bind.protocolName),
            )
          : // Only grants the app's own sign-in issued; the grant names the project.
            eq(tenantMcpGrants.audience, "app"),
      ),
    )
    .limit(1);
  return row ?? null;
}

/** The grant behind an access token presented to `/mcp` at `target`, or null. */
export async function authenticateTenantMcpAccessToken(
  token: string,
  target: ProtocolDeploymentReleaseTarget,
  now = new Date(),
) {
  const protocolName = protocolNameOfTarget(target);
  if (protocolName === null) return null;
  return accessTokenGrant(token, now, { audience: "customer_origin", protocolName });
}

/**
 * The grant behind an access token presented to the hypequery app's
 * `/mcp`, with the project it is bound to, or null.
 */
export async function authenticateAppTenantMcpAccessToken(token: string, now = new Date()) {
  return accessTokenGrant(token, now, { audience: "app" });
}

export type AuthenticatedTenantMcpGrant = NonNullable<
  Awaited<ReturnType<typeof authenticateTenantMcpAccessToken>>
>;

/** Marks the grant used, at most once a minute. */
export async function touchTenantMcpGrant(grantId: string, now = new Date()) {
  await db
    .update(tenantMcpGrants)
    .set({ lastUsedAt: now })
    .where(
      and(
        eq(tenantMcpGrants.id, grantId),
        or(
          isNull(tenantMcpGrants.lastUsedAt),
          lt(tenantMcpGrants.lastUsedAt, new Date(now.getTime() - LAST_USED_RESOLUTION_MS)),
        ),
      ),
    );
}

/** A presented refresh token and its grant, for this token endpoint, whatever their state. */
export async function readTenantMcpRefreshToken(scope: TenantMcpTokenScope, token: string) {
  const [row] = await db
    .select({
      ...grantColumns,
      tokenId: tenantMcpTokens.id,
      familyId: tenantMcpTokens.familyId,
      expiresAt: tenantMcpTokens.expiresAt,
      rotatedAt: tenantMcpTokens.rotatedAt,
      tokenRevokedAt: tenantMcpTokens.revokedAt,
      grantRevokedAt: tenantMcpGrants.revokedAt,
      upstreamRefreshToken: tenantMcpGrants.upstreamRefreshToken,
      authenticatedAt: tenantMcpGrants.authenticatedAt,
    })
    .from(tenantMcpTokens)
    .innerJoin(tenantMcpGrants, eq(tenantMcpGrants.id, tenantMcpTokens.grantId))
    .where(
      and(
        eq(tenantMcpTokens.hashedToken, hashTenantMcpSecret("refresh", token)),
        eq(tenantMcpTokens.kind, "refresh"),
        grantsOf(scope),
      ),
    )
    .limit(1);
  return row ?? null;
}

/**
 * Spends a refresh token: only one caller ever succeeds, and never after it
 * was rotated, revoked or expired. A second presentation is reuse.
 */
export async function rotateTenantMcpRefreshToken(tokenId: string, now = new Date()) {
  const rows = await db
    .update(tenantMcpTokens)
    .set({ rotatedAt: now })
    .where(
      and(
        eq(tenantMcpTokens.id, tokenId),
        eq(tenantMcpTokens.kind, "refresh"),
        isNull(tenantMcpTokens.rotatedAt),
        isNull(tenantMcpTokens.revokedAt),
        gt(tenantMcpTokens.expiresAt, now),
      ),
    )
    .returning({ familyId: tenantMcpTokens.familyId });
  const familyId = rows[0]?.familyId;
  if (familyId === undefined) return false;
  // Expired tokens of the family are never read again.
  await db
    .delete(tenantMcpTokens)
    .where(and(eq(tenantMcpTokens.familyId, familyId), lt(tenantMcpTokens.expiresAt, now)));
  return true;
}

/**
 * Hands back a refresh token this request rotated at `rotatedAt` but could
 * not replace (the provider was unreachable), so the client may retry with
 * it. Not once the family was revoked.
 */
export async function releaseTenantMcpRefreshToken(tokenId: string, rotatedAt: Date) {
  await db
    .update(tenantMcpTokens)
    .set({ rotatedAt: null })
    .where(
      and(
        eq(tenantMcpTokens.id, tokenId),
        eq(tenantMcpTokens.rotatedAt, rotatedAt),
        isNull(tenantMcpTokens.revokedAt),
      ),
    );
}

/** Ends every token of one family: a stolen refresh token was replayed, or the client logged out. */
export async function revokeTenantMcpTokenFamily(familyId: string, now = new Date()) {
  await atomically((executor) => [
    // Waits out any refresh issuing into the family (it holds its parent
    // token for share), so the update after it sees what that refresh issued.
    executor.execute(sql`
      SELECT id FROM tenant_mcp_token WHERE family_id = ${familyId} FOR UPDATE
    `),
    executor
      .update(tenantMcpTokens)
      .set({ revokedAt: now })
      .where(and(eq(tenantMcpTokens.familyId, familyId), isNull(tenantMcpTokens.revokedAt))),
  ]);
}

/** Stores the provider's rotated refresh token for the grant, while it is live. */
export async function setTenantMcpUpstreamRefreshToken(
  grantId: string,
  upstreamRefreshToken: EncryptedSecretPayload,
) {
  await db
    .update(tenantMcpGrants)
    .set({ upstreamRefreshToken })
    .where(and(eq(tenantMcpGrants.id, grantId), isNull(tenantMcpGrants.revokedAt)));
}

/**
 * The writes that end a project's live grants matching `where`, for
 * `atomically`: the grants (and the provider refresh tokens they held), every
 * token they issued, and one audit event when this write ended any. The
 * project always binds. Resolves, first, to the grants it ended.
 */
export function revokeTenantMcpGrantWrites(
  executor: typeof db,
  projectId: string,
  where: SQL,
  revocation: {
    readonly actor: AuditActor;
    readonly reason: TenantMcpRevocationReason;
    readonly now: Date;
    readonly targetId?: string;
    readonly metadata?: Readonly<Record<string, unknown>>;
  },
) {
  const { actor, reason, now } = revocation;
  const stamp = now.toISOString();
  return [
    executor
      .update(tenantMcpGrants)
      .set({ revokedAt: now, revokedReason: reason, upstreamRefreshToken: null })
      .where(
        and(eq(tenantMcpGrants.projectId, projectId), isNull(tenantMcpGrants.revokedAt), where),
      )
      .returning({ id: tenantMcpGrants.id }),
    // Every token of a grant this write ended, so a grant revived by a later
    // sign-in never brings them back.
    executor.execute(sql`
      UPDATE tenant_mcp_token SET revoked_at = ${stamp}::timestamptz
      WHERE revoked_at IS NULL AND grant_id IN (
        SELECT id FROM tenant_mcp_grant
        WHERE project_id = ${projectId} AND revoked_at = ${stamp}::timestamptz
      )
    `),
    executor.execute(
      auditEventForProject({
        projectId,
        actor,
        action: "tenant_mcp.grant_revoked",
        targetType: "tenant_mcp_grant",
        targetId: revocation.targetId,
        metadata: { reason, ...revocation.metadata },
        createdAt: now,
        onlyIf: revokedInThisWrite(tenantMcpGrants, eq(tenantMcpGrants.projectId, projectId), now),
      }),
    ),
  ] as const;
}

/**
 * Ends grants and every token they issued, and audits it, in one transaction.
 * `which` narrows to one grant or one tenant's; the project always binds.
 */
async function revokeGrants(
  projectId: string,
  which: { readonly grantId: string } | { readonly tenantKey: string },
  actor: AuditActor,
  reason: TenantMcpRevocationReason,
  now: Date,
) {
  const revoked = await atomically((executor) =>
    "grantId" in which
      ? revokeTenantMcpGrantWrites(executor, projectId, eq(tenantMcpGrants.id, which.grantId), {
          actor,
          reason,
          now,
          targetId: which.grantId,
        })
      : revokeTenantMcpGrantWrites(
          executor,
          projectId,
          eq(tenantMcpGrants.tenantKey, which.tenantKey),
          { actor, reason, now, metadata: { tenantKey: which.tenantKey } },
        ),
  );
  return revoked.length;
}

export async function revokeTenantMcpGrant(
  projectId: string,
  grantId: string,
  actor: AuditActor,
  reason: TenantMcpRevocationReason = "admin",
  now = new Date(),
) {
  return (await revokeGrants(projectId, { grantId }, actor, reason, now)) > 0;
}

/** Ends every MCP grant of one tenant: an Admin asked, or the tenant was disabled or removed. */
export async function revokeTenantMcpGrantsForTenant(
  projectId: string,
  tenantKey: string,
  actor: AuditActor,
  reason: TenantMcpRevocationReason = "admin",
  now = new Date(),
) {
  return revokeGrants(projectId, { tenantKey }, actor, reason, now);
}

/** Which of `tenantKeys` still have a live grant, so a bulk disable revokes only those. */
export async function tenantKeysWithLiveTenantMcpGrants(
  projectId: string,
  tenantKeys: readonly string[],
): Promise<string[]> {
  if (tenantKeys.length === 0) return [];
  const rows = await db
    .selectDistinct({ tenantKey: tenantMcpGrants.tenantKey })
    .from(tenantMcpGrants)
    .where(
      and(
        eq(tenantMcpGrants.projectId, projectId),
        inArray(tenantMcpGrants.tenantKey, [...tenantKeys]),
        isNull(tenantMcpGrants.revokedAt),
      ),
    );
  return rows.map((row) => row.tenantKey);
}

/** Active tenant MCP grants, by tenant then user, for Customer access. */
export async function listTenantMcpGrants(projectId: string) {
  return db
    .select({
      id: tenantMcpGrants.id,
      tenantKey: tenantMcpGrants.tenantKey,
      tenantName: embedTenants.displayName,
      subject: tenantMcpGrants.subject,
      subjectLabel: tenantMcpGrants.subjectLabel,
      permissionSet: embedPermissionSets.name,
      clientName: tenantMcpGrants.clientName,
      audience: tenantMcpGrants.audience,
      createdAt: tenantMcpGrants.createdAt,
      authenticatedAt: tenantMcpGrants.authenticatedAt,
      lastUsedAt: tenantMcpGrants.lastUsedAt,
    })
    .from(tenantMcpGrants)
    .innerJoin(embedPermissionSets, eq(embedPermissionSets.id, tenantMcpGrants.permissionSetId))
    .leftJoin(
      embedTenants,
      and(
        eq(embedTenants.projectId, tenantMcpGrants.projectId),
        eq(embedTenants.tenantKey, tenantMcpGrants.tenantKey),
      ),
    )
    .where(and(eq(tenantMcpGrants.projectId, projectId), isNull(tenantMcpGrants.revokedAt)))
    .orderBy(
      asc(tenantMcpGrants.tenantKey),
      asc(tenantMcpGrants.subject),
      desc(tenantMcpGrants.lastUsedAt),
    )
    .limit(1_000);
}

/** The family and client of an access or refresh token, for revocation (RFC 7009). */
export async function findTenantMcpTokenFamily(
  scope: TenantMcpTokenScope,
  kind: "access" | "refresh",
  token: string,
) {
  const [row] = await db
    .select({
      familyId: tenantMcpTokens.familyId,
      clientId: tenantMcpGrants.clientId,
      tokenRevokedAt: tenantMcpTokens.revokedAt,
      grantRevokedAt: tenantMcpGrants.revokedAt,
      expiresAt: tenantMcpTokens.expiresAt,
    })
    .from(tenantMcpTokens)
    .innerJoin(tenantMcpGrants, eq(tenantMcpGrants.id, tenantMcpTokens.grantId))
    .where(
      and(
        eq(tenantMcpTokens.hashedToken, hashTenantMcpSecret(kind, token)),
        eq(tenantMcpTokens.kind, kind),
        grantsOf(scope),
      ),
    )
    .limit(1);
  if (!row) return null;
  return {
    familyId: row.familyId,
    clientId: row.clientId,
    // Nothing left to revoke: the token or grant was revoked, or a refresh
    // token has expired. An expired access token still revokes its family,
    // whose refresh token may be live.
    ended:
      row.tokenRevokedAt !== null ||
      row.grantRevokedAt !== null ||
      (kind === "refresh" && row.expiresAt <= new Date()),
  };
}

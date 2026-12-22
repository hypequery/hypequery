import { and, desc, eq, gt, isNotNull, isNull, sql } from "drizzle-orm";
import type { ProtocolDeploymentReleaseTarget } from "@hypequery/protocol";
import { db } from "@/db";
import { gatewayCredentials, projects } from "@/db/schema";
import { protocolNameOfTarget } from "@/lib/projects/protocol-target";
import {
  GATEWAY_CREDENTIAL_TTL_MS,
  hashGatewayCredentialToken,
  isGatewayCredentialToken,
  issueGatewayCredentialToken,
} from "./token";
import type { StoredTenantAuthority, TenantAuthority } from "./tenant-authority";
import { SYSTEM_ACTOR, userActor, type AuditActor } from "@/lib/audit/events";
import { atomically, auditEventForProject, revokedInThisWrite } from "@/lib/audit/store";

type Database = typeof db;

export type GatewayCredentialKind = "server" | "oauth";

/**
 * Expiry of a credential the app owns. It ends when its owner revokes it (an
 * issuer's credential with the issuer), so it has no date of its own.
 */
export const MANAGED_CREDENTIAL_EXPIRES_AT = new Date("9999-12-31T23:59:59.000Z");

/**
 * A credential that still works: not revoked and not expired. The one
 * definition, in SQL here and for a row already read in `isLiveCredential`.
 */
export function liveCredential(now = new Date()) {
  return and(isNull(gatewayCredentials.revokedAt), gt(gatewayCredentials.expiresAt, now))!;
}

export function isLiveCredential(
  credential: { readonly revokedAt: Date | null; readonly expiresAt: Date },
  now = new Date(),
) {
  return credential.revokedAt === null && credential.expiresAt > now;
}

export type AuthenticatedGatewayCredential = {
  readonly credentialId: string;
  readonly projectId: string;
  readonly kind: GatewayCredentialKind;
  /** The signed-in user an OAuth grant acts for; absent for server credentials (API keys). */
  readonly userId?: string;
  readonly roles: readonly string[];
  readonly scopes: readonly string[];
  readonly tenantAuthority: TenantAuthority;
};

export async function createGatewayCredential(input: {
  readonly projectId: string;
  readonly createdByUserId: string;
  readonly label: string;
  readonly roles: readonly string[];
  readonly scopes: readonly string[];
  readonly tenantAuthority?: StoredTenantAuthority;
  readonly now?: Date;
  /** An OAuth grant's access token; runtime keys are `server`. */
  readonly kind?: GatewayCredentialKind;
  readonly expiresAt?: Date;
  /** The app owns it: never expires, hidden from Keys, not usable as a bearer token. */
  readonly managedBy?: "jwt-issuer" | "signing-key";
}) {
  const issued = issueGatewayCredentialToken();
  const now = input.now ?? new Date();
  const expiresAt = input.managedBy
    ? MANAGED_CREDENTIAL_EXPIRES_AT
    : (input.expiresAt ?? new Date(now.getTime() + GATEWAY_CREDENTIAL_TTL_MS));
  const id = crypto.randomUUID();
  const kind = input.kind ?? "server";
  const tenantAuthority = input.tenantAuthority ?? { kind: "trusted-server" };
  const inserted = await atomically((executor) => [
    executor
      .insert(gatewayCredentials)
      .values({
        id,
        projectId: input.projectId,
        createdByUserId: input.createdByUserId,
        label: input.label,
        kind,
        managedBy: input.managedBy ?? null,
        roles: input.roles,
        scopes: input.scopes,
        tenantAuthority,
        hashedToken: issued.hashedToken,
        tokenPrefix: issued.tokenPrefix,
        expiresAt,
        createdAt: now,
      })
      .returning({
        id: gatewayCredentials.id,
        label: gatewayCredentials.label,
        kind: gatewayCredentials.kind,
        roles: gatewayCredentials.roles,
        scopes: gatewayCredentials.scopes,
        tenantAuthority: gatewayCredentials.tenantAuthority,
        tokenPrefix: gatewayCredentials.tokenPrefix,
        createdAt: gatewayCredentials.createdAt,
        expiresAt: gatewayCredentials.expiresAt,
      }),
    executor.execute(
      auditEventForProject({
        projectId: input.projectId,
        actor: userActor(input.createdByUserId),
        action: "api_key.created",
        targetType: "gateway_credential",
        targetId: id,
        // The prefix is the public, displayed part; the token itself never is.
        metadata: {
          kind,
          label: input.label,
          tokenPrefix: issued.tokenPrefix,
          projectId: input.projectId,
          roles: [...input.roles],
          scopes: [...input.scopes],
          tenantAuthority: tenantAuthority.kind,
          expiresAt: expiresAt.toISOString(),
          managedBy: input.managedBy ?? null,
        },
        createdAt: now,
      }),
    ),
  ]);
  const credential = inserted[0];
  if (!credential) throw new Error("Could not create the gateway credential.");

  return Object.freeze({ ...credential, token: issued.token });
}

/**
 * Replaces a live credential's token, for an OAuth grant refreshing its access
 * token. The old token stops working at once. Returns null if the credential
 * was revoked in the meantime.
 */
export async function rotateGatewayCredentialToken(
  credentialId: string,
  expiresAt: Date,
): Promise<{ readonly token: string; readonly expiresAt: Date } | null> {
  const issued = issueGatewayCredentialToken();
  const rotated = await db
    .update(gatewayCredentials)
    .set({ hashedToken: issued.hashedToken, tokenPrefix: issued.tokenPrefix, expiresAt })
    .where(and(eq(gatewayCredentials.id, credentialId), isNull(gatewayCredentials.revokedAt)))
    .returning({ id: gatewayCredentials.id });
  return rotated[0] ? Object.freeze({ token: issued.token, expiresAt }) : null;
}

/** Revokes a credential wherever it lives; used when a refresh token is replayed. */
export async function revokeGatewayCredentialById(credentialId: string, now = new Date()) {
  await db
    .update(gatewayCredentials)
    .set({ revokedAt: now })
    .where(and(eq(gatewayCredentials.id, credentialId), isNull(gatewayCredentials.revokedAt)));
}

export async function listGatewayCredentials(projectId: string) {
  return (
    db
      .select({
        id: gatewayCredentials.id,
        label: gatewayCredentials.label,
        kind: gatewayCredentials.kind,
        roles: gatewayCredentials.roles,
        scopes: gatewayCredentials.scopes,
        tenantAuthority: gatewayCredentials.tenantAuthority,
        tokenPrefix: gatewayCredentials.tokenPrefix,
        createdAt: gatewayCredentials.createdAt,
        expiresAt: gatewayCredentials.expiresAt,
        lastUsedAt: gatewayCredentials.lastUsedAt,
        revokedAt: gatewayCredentials.revokedAt,
      })
      .from(gatewayCredentials)
      // Credentials the app owns are managed where their owner is, not on Keys.
      .where(and(eq(gatewayCredentials.projectId, projectId), isNull(gatewayCredentials.managedBy)))
      .orderBy(desc(gatewayCredentials.createdAt))
  );
}

/**
 * Revokes a key of this project and records who did it in the same
 * transaction. False when it isn't this project's, was already revoked, or
 * is one the app owns (an issuer's credential ends with its issuer).
 */
export async function revokeGatewayCredential(
  projectId: string,
  credentialId: string,
  options: { readonly now?: Date; readonly actor?: AuditActor } = {},
) {
  return atomically((executor) =>
    revokeCredentialWrites(executor, projectId, credentialId, { ...options, managed: false }),
  ).then((revoked) => revoked.length > 0);
}

/**
 * The writes that revoke one credential and audit it, for callers that revoke
 * inside a larger transaction. `managed` picks which kind it may be: a member's
 * key, or one the app owns, whose owner decides when it ends.
 */
export function revokeCredentialWrites(
  executor: Database,
  projectId: string,
  credentialId: string,
  options: { readonly now?: Date; readonly actor?: AuditActor; readonly managed: boolean },
) {
  const now = options.now ?? new Date();
  return [
    executor
      .update(gatewayCredentials)
      .set({ revokedAt: now })
      .where(
        and(
          eq(gatewayCredentials.id, credentialId),
          eq(gatewayCredentials.projectId, projectId),
          isNull(gatewayCredentials.revokedAt),
          options.managed
            ? isNotNull(gatewayCredentials.managedBy)
            : isNull(gatewayCredentials.managedBy),
        ),
      )
      .returning({ id: gatewayCredentials.id }),
    executor.execute(
      auditEventForProject({
        projectId,
        actor: options.actor ?? SYSTEM_ACTOR,
        action: "api_key.revoked",
        targetType: "gateway_credential",
        targetId: credentialId,
        metadata: { projectId },
        storedMetadata: sql`(
          SELECT jsonb_build_object('kind', c.kind, 'label', c.label, 'tokenPrefix', c.token_prefix)
          FROM gateway_credential c WHERE c.id = ${credentialId}
        )`,
        createdAt: now,
        // Only when the update above revoked it, not an earlier revocation.
        onlyIf: revokedInThisWrite(
          gatewayCredentials,
          and(eq(gatewayCredentials.id, credentialId), eq(gatewayCredentials.projectId, projectId)),
          now,
        ),
      }),
    ),
  ] as const;
}

export async function authenticateGatewayCredential(
  token: string,
  target: ProtocolDeploymentReleaseTarget,
  now = new Date(),
): Promise<AuthenticatedGatewayCredential | null> {
  if (!isGatewayCredentialToken(token)) return null;
  const protocolName = protocolNameOfTarget(target);
  if (protocolName === null) return null;

  const candidates = await db
    .select({ id: gatewayCredentials.id })
    .from(gatewayCredentials)
    .innerJoin(projects, eq(gatewayCredentials.projectId, projects.id))
    .where(
      and(
        eq(gatewayCredentials.hashedToken, hashGatewayCredentialToken(token)),
        eq(projects.protocolName, protocolName),
        liveCredential(now),
        // A managed credential's token is discarded at creation; refuse it anyway.
        isNull(gatewayCredentials.managedBy),
      ),
    )
    .limit(1);
  const candidate = candidates[0];
  if (!candidate) return null;

  const authenticated = await db
    .update(gatewayCredentials)
    .set({ lastUsedAt: now })
    .where(and(eq(gatewayCredentials.id, candidate.id), liveCredential(now)))
    .returning({
      credentialId: gatewayCredentials.id,
      projectId: gatewayCredentials.projectId,
      kind: gatewayCredentials.kind,
      roles: gatewayCredentials.roles,
      scopes: gatewayCredentials.scopes,
      tenantAuthority: gatewayCredentials.tenantAuthority,
    });
  return authenticated[0] ?? null;
}

/**
 * The project a server credential belongs to, revoked or expired included,
 * when it is in the target's project. Only for attributing a refusal
 * to the customer whose key a token named; never authenticates anything.
 */
export async function findServerCredentialProject(
  credentialId: string,
  target: ProtocolDeploymentReleaseTarget,
): Promise<string | null> {
  const protocolName = protocolNameOfTarget(target);
  if (protocolName === null) return null;
  const [row] = await db
    .select({ projectId: gatewayCredentials.projectId })
    .from(gatewayCredentials)
    .innerJoin(projects, eq(gatewayCredentials.projectId, projects.id))
    .where(
      and(
        eq(gatewayCredentials.id, credentialId),
        eq(gatewayCredentials.kind, "server"),
        eq(projects.protocolName, protocolName),
      ),
    )
    .limit(1);
  return row?.projectId ?? null;
}

/**
 * A server credential's live state, by id, if it still serves this target.
 *
 * Embed tokens name the credential that minted them and read it here on every
 * request, so revoking the credential, letting it expire, or narrowing its
 * tenants takes effect on the token's next request, not when it expires.
 */
export async function readLiveServerCredential(
  credentialId: string,
  target: ProtocolDeploymentReleaseTarget,
  now = new Date(),
): Promise<AuthenticatedGatewayCredential | null> {
  const protocolName = protocolNameOfTarget(target);
  if (protocolName === null) return null;
  const rows = await db
    .select({
      credentialId: gatewayCredentials.id,
      projectId: gatewayCredentials.projectId,
      kind: gatewayCredentials.kind,
      roles: gatewayCredentials.roles,
      scopes: gatewayCredentials.scopes,
      tenantAuthority: gatewayCredentials.tenantAuthority,
    })
    .from(gatewayCredentials)
    .innerJoin(projects, eq(gatewayCredentials.projectId, projects.id))
    .where(
      and(
        eq(gatewayCredentials.id, credentialId),
        eq(gatewayCredentials.kind, "server"),
        eq(projects.protocolName, protocolName),
        liveCredential(now),
      ),
    )
    .limit(1);
  return rows[0] ?? null;
}

import type { ProtocolDeploymentReleaseTarget } from "@hypequery/protocol";
import { and, eq, isNull, sql, type SQL } from "drizzle-orm";
import { db } from "@/db";
import { embedJwtIssuers, embedPermissionSets, gatewayCredentials, projects } from "@/db/schema";
import type { AuditActor } from "@/lib/audit/events";
import { auditActingFor, withVia } from "@/lib/audit/acting";
import { atomically, auditEventForProject } from "@/lib/audit/store";
import { protocolNameOfTarget } from "@/lib/projects/protocol-target";
import {
  createGatewayCredential,
  liveCredential,
  revokeCredentialWrites,
} from "@/lib/gateway-credentials/store";
import type { EmbedJwtIssuerInput } from "./schemas";

const issuerColumns = {
  id: embedJwtIssuers.id,
  projectId: embedJwtIssuers.projectId,
  credentialId: embedJwtIssuers.credentialId,
  issuer: embedJwtIssuers.issuer,
  audience: embedJwtIssuers.audience,
  jwksUri: embedJwtIssuers.jwksUri,
  algorithms: embedJwtIssuers.algorithms,
  subjectClaim: embedJwtIssuers.subjectClaim,
  tenantClaim: embedJwtIssuers.tenantClaim,
  permissionSetClaim: embedJwtIssuers.permissionSetClaim,
  defaultPermissionSetId: embedJwtIssuers.defaultPermissionSetId,
  constraintsClaim: embedJwtIssuers.constraintsClaim,
  maxTokenLifetimeSeconds: embedJwtIssuers.maxTokenLifetimeSeconds,
  revision: embedJwtIssuers.revision,
  updatedAt: embedJwtIssuers.updatedAt,
};

export type EmbedJwtIssuer = NonNullable<Awaited<ReturnType<typeof readEmbedJwtIssuer>>>;

/** An issuer from a raw row (`SELECT * FROM written`), mapped as Drizzle maps a select. */
function issuerFromRow(row: Record<string, unknown>): EmbedJwtIssuer {
  return Object.fromEntries(
    Object.entries(issuerColumns).map(([key, column]) => {
      const value = row[column.name];
      return [key, value === null || value === undefined ? null : column.mapFromDriverValue(value)];
    }),
  ) as EmbedJwtIssuer;
}

/** The configuration refers to something outside its project, or not a server credential. */
export class EmbedJwtIssuerReferenceError extends Error {}

export async function readEmbedJwtIssuer(projectId: string) {
  const [row] = await db
    .select(issuerColumns)
    .from(embedJwtIssuers)
    .where(eq(embedJwtIssuers.projectId, projectId))
    .limit(1);
  return row ?? null;
}

/** The issuer configured for a gateway target, read per request. */
export async function readEmbedJwtIssuerForTarget(target: ProtocolDeploymentReleaseTarget) {
  const protocolName = protocolNameOfTarget(target);
  if (protocolName === null) return null;
  const [row] = await db
    .select(issuerColumns)
    .from(embedJwtIssuers)
    .innerJoin(projects, eq(embedJwtIssuers.projectId, projects.id))
    .where(eq(projects.protocolName, protocolName))
    .limit(1);
  return row ?? null;
}

/**
 * A member's server key the sign-ins may act under: live (an expired one would
 * be saved only to report itself unhealthy), this project's, not one the app owns.
 */
async function assertCredential(projectId: string, credentialId: string) {
  const [credential] = await db
    .select({ id: gatewayCredentials.id })
    .from(gatewayCredentials)
    .where(
      and(
        eq(gatewayCredentials.id, credentialId),
        eq(gatewayCredentials.projectId, projectId),
        eq(gatewayCredentials.kind, "server"),
        liveCredential(),
        isNull(gatewayCredentials.managedBy),
      ),
    )
    .limit(1);
  if (!credential) throw new EmbedJwtIssuerReferenceError("credential");
}

async function assertPermissionSet(projectId: string, permissionSetId: string | null) {
  if (permissionSetId === null) return;
  const [set] = await db
    .select({ id: embedPermissionSets.id })
    .from(embedPermissionSets)
    .where(
      and(
        eq(embedPermissionSets.id, permissionSetId),
        eq(embedPermissionSets.projectId, projectId),
      ),
    )
    .limit(1);
  if (!set) throw new EmbedJwtIssuerReferenceError("permission-set");
}

/** The issuer's credential when the app owns it, else null. */
async function managedCredentialOf(projectId: string, credentialId: string) {
  const [row] = await db
    .select({ id: gatewayCredentials.id })
    .from(gatewayCredentials)
    .where(
      and(
        eq(gatewayCredentials.id, credentialId),
        eq(gatewayCredentials.projectId, projectId),
        eq(gatewayCredentials.managedBy, "jwt-issuer"),
        isNull(gatewayCredentials.revokedAt),
      ),
    )
    .limit(1);
  return row?.id ?? null;
}

async function revokeManaged(projectId: string, credentialId: string, actor: AuditActor) {
  await atomically((executor) =>
    revokeCredentialWrites(executor, projectId, credentialId, { actor, managed: true }),
  );
}

/**
 * Creates the project's issuer, or replaces it when `expectedRevision`
 * matches. Returns `"stale"` when it doesn't, and `"exists"` when creating
 * over an existing one.
 *
 * Sign-ins act under a credential. A member may name one of their server
 * keys; otherwise the app keeps its own: created with the issuer, given
 * the roles and scopes asked for, never expiring, and revoked when the issuer
 * is removed or switched to a member's key.
 */
export async function saveEmbedJwtIssuer(
  projectId: string,
  input: EmbedJwtIssuerInput,
  actorUserId: string,
) {
  const { expectedRevision, credentialId: chosen, roles, scopes, ...values } = input;
  if (chosen !== null) await assertCredential(projectId, chosen);
  await assertPermissionSet(projectId, values.defaultPermissionSetId);

  const current = expectedRevision === undefined ? null : await readEmbedJwtIssuer(projectId);
  const currentManaged = current
    ? await managedCredentialOf(projectId, current.credentialId)
    : null;
  let credentialId = chosen ?? currentManaged;
  let created: string | null = null;
  if (credentialId === null) {
    const credential = await createGatewayCredential({
      projectId,
      createdByUserId: actorUserId,
      label: "Customer sign-in",
      roles,
      scopes,
      // The tenant comes from the verified token's claim.
      tenantAuthority: { kind: "trusted-server" },
      managedBy: "jwt-issuer",
    });
    // The token is discarded: nothing may present this credential directly.
    credentialId = created = credential.id;
  }

  // The event commits with the write, and only if the write happened. It
  // carries everything a save can widen (the managed credential's roles and
  // scopes, the claims, the lifetime) and what each claim replaced. URLs are
  // clipped at 200 characters in the log, so their hosts are kept apart.
  const acting = auditActingFor(actorUserId);
  const audit = (onlyIf: SQL) =>
    auditEventForProject({
      projectId,
      actor: acting.actor,
      action: "customer_access.jwt_issuer_saved",
      targetType: "project",
      targetId: projectId,
      onlyIf,
      metadata: withVia(
        {
          issuer: values.issuer,
          issuerHost: hostOf(values.issuer),
          audience: values.audience,
          jwksUri: withoutQuery(values.jwksUri),
          jwksHost: hostOf(values.jwksUri),
          algorithms: [...values.algorithms],
          subjectClaim: values.subjectClaim,
          tenantClaim: values.tenantClaim,
          permissionSetClaim: values.permissionSetClaim,
          constraintsClaim: values.constraintsClaim,
          // Not `…TokenLifetime…`: the log drops keys that look like they hold a token.
          maxLifetimeSeconds: values.maxTokenLifetimeSeconds,
          defaultPermissionSetId: values.defaultPermissionSetId,
          credentialId,
          roles: chosen === null ? [...roles] : null,
          scopes: chosen === null ? [...scopes] : null,
          previousIssuer: current?.issuer ?? null,
          previousJwksUri: current ? withoutQuery(current.jwksUri) : null,
          // Computed before the query string is dropped: a policy change in it
          // (Azure AD B2C's ?p=…) is a change of keys.
          jwksUriChanged: current ? current.jwksUri !== values.jwksUri : null,
          previousAudience: current?.audience ?? null,
          previousSubjectClaim: current?.subjectClaim ?? null,
          previousTenantClaim: current?.tenantClaim ?? null,
          previousPermissionSetClaim: current?.permissionSetClaim ?? null,
          previousConstraintsClaim: current?.constraintsClaim ?? null,
        },
        acting,
      ),
    });
  // A re-save keeping the app's credential sets its roles and scopes in the
  // same transaction as the issuer and the event, and only if the issuer write
  // happened.
  const widen =
    currentManaged !== null && currentManaged === credentialId && chosen === null
      ? { credentialId: currentManaged, roles, scopes }
      : null;
  const saved = await writeIssuer(
    projectId,
    { ...values, credentialId },
    expectedRevision,
    audit,
    widen,
  );
  if (typeof saved !== "object" || saved === null) {
    if (created) await revokeManaged(projectId, created, acting.actor);
    return saved;
  }
  if (currentManaged !== null && currentManaged !== credentialId) {
    await revokeManaged(projectId, currentManaged, acting.actor);
  }
  return saved;
}

/** A URL for the audit log: a query string or fragment can carry a key, so neither is kept. */
function withoutQuery(url: string): string {
  return url.replace(/[?#].*$/s, "");
}

/**
 * A URL's host name, or null when it doesn't parse. The log clips values at
 * 200 characters from the end, which would cut off the registrable domain of
 * a long host, so a long one keeps its end instead.
 */
function hostOf(url: string): string | null {
  try {
    const host = new URL(url).hostname;
    return host.length > 190 ? `…${host.slice(-189)}` : host;
  } catch {
    return null;
  }
}

async function writeIssuer(
  projectId: string,
  values: Omit<EmbedJwtIssuerInput, "expectedRevision" | "roles" | "scopes"> & {
    readonly credentialId: string;
  },
  expectedRevision: number | undefined,
  audit: (onlyIf: SQL) => SQL,
  widen: {
    readonly credentialId: string;
    readonly roles: readonly string[];
    readonly scopes: readonly string[];
  } | null,
) {
  // One statement: the issuer write, then the managed credential's roles and
  // scopes and the audit event, each only if the write returned its row. A
  // stale save or a create over an existing issuer returns none, so it changes
  // nothing else; a failed audit insert rolls the write back.
  const written = sql`EXISTS (SELECT 1 FROM written)`;
  const write =
    expectedRevision === undefined
      ? db
          .insert(embedJwtIssuers)
          .values({ projectId, ...values })
          .onConflictDoNothing({ target: embedJwtIssuers.projectId })
          .returning()
      : db
          .update(embedJwtIssuers)
          .set({ ...values, revision: sql`${embedJwtIssuers.revision} + 1`, updatedAt: new Date() })
          .where(
            and(
              eq(embedJwtIssuers.projectId, projectId),
              eq(embedJwtIssuers.revision, expectedRevision),
            ),
          )
          .returning();
  const widened = widen
    ? sql`, widened AS (${db
        .update(gatewayCredentials)
        .set({ roles: [...widen.roles], scopes: [...widen.scopes] })
        .where(
          and(
            eq(gatewayCredentials.id, widen.credentialId),
            eq(gatewayCredentials.projectId, projectId),
            written,
          ),
        )
        .getSQL()})`
    : sql``;
  const result = await db.execute<Record<string, unknown>>(
    sql`WITH written AS (${write.getSQL()})${widened}, audited AS (${audit(written)}) SELECT * FROM written`,
  );
  // The row this statement wrote, not a second read that another save could follow.
  const [row] = result.rows;
  if (row) return issuerFromRow(row);
  if (expectedRevision === undefined) return "exists" as const;
  return (await readEmbedJwtIssuer(projectId)) ? ("stale" as const) : null;
}

/**
 * Removes the issuer, and revokes its credential in the same transaction when
 * the app owns it: nothing else can use that credential, so it must not outlive
 * the sign-in it served.
 */
export async function deleteEmbedJwtIssuer(projectId: string, actorUserId: string) {
  const current = await readEmbedJwtIssuer(projectId);
  if (!current) return false;
  const managed = await managedCredentialOf(projectId, current.credentialId);
  const acting = auditActingFor(actorUserId);
  // The removal and its event are one statement: a remove-then-save shows as
  // a removal and a new issuer in the log, not as a first save.
  const removal = db
    .delete(embedJwtIssuers)
    .where(and(eq(embedJwtIssuers.projectId, projectId), eq(embedJwtIssuers.id, current.id)))
    .returning({ id: embedJwtIssuers.id });
  const event = auditEventForProject({
    projectId,
    actor: acting.actor,
    action: "customer_access.jwt_issuer_removed",
    targetType: "project",
    targetId: projectId,
    onlyIf: sql`EXISTS (SELECT 1 FROM removed)`,
    metadata: withVia(
      {
        issuer: current.issuer,
        jwksUri: withoutQuery(current.jwksUri),
        tenantClaim: current.tenantClaim,
        credentialId: current.credentialId,
      },
      acting,
    ),
  });
  const removed = await atomically((executor) => [
    executor.execute<{ id: string }>(
      sql`WITH removed AS (${removal.getSQL()}), audited AS (${event}) SELECT id FROM removed`,
    ),
    ...(managed
      ? revokeCredentialWrites(executor, projectId, managed, {
          actor: acting.actor,
          managed: true,
        })
      : []),
  ]);
  return removed.rows.length > 0;
}

/** What sign-ins act with: whether the app owns the credential, and its roles and scopes. */
export async function readEmbedJwtIssuerAccess(projectId: string, issuer: EmbedJwtIssuer) {
  const [row] = await db
    .select({
      managedBy: gatewayCredentials.managedBy,
      roles: gatewayCredentials.roles,
      scopes: gatewayCredentials.scopes,
    })
    .from(gatewayCredentials)
    .where(
      and(
        eq(gatewayCredentials.id, issuer.credentialId),
        eq(gatewayCredentials.projectId, projectId),
      ),
    )
    .limit(1);
  return row ? { managed: row.managedBy !== null, roles: row.roles, scopes: row.scopes } : null;
}

/**
 * Whether the issuer can currently authenticate anyone. Tokens fail closed
 * when its credential is revoked or expired, or when it has neither a
 * permission set claim nor a surviving default set, so settings say why.
 */
export async function readEmbedJwtIssuerHealth(projectId: string, issuer: EmbedJwtIssuer) {
  const [credential] = await db
    .select({ id: gatewayCredentials.id })
    .from(gatewayCredentials)
    .where(
      and(
        eq(gatewayCredentials.id, issuer.credentialId),
        eq(gatewayCredentials.projectId, projectId),
        liveCredential(),
      ),
    )
    .limit(1);
  return {
    credential: credential ? ("active" as const) : ("revoked-or-expired" as const),
    permissionSet:
      issuer.permissionSetClaim === null && issuer.defaultPermissionSetId === null
        ? ("missing" as const)
        : ("ok" as const),
  };
}

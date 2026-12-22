import type { ProtocolDeploymentReleaseTarget } from "@hypequery/protocol";
import { and, count, desc, eq, isNull, sql } from "drizzle-orm";
import { db } from "@/db";
import { projectSigningKeys, projects } from "@/db/schema";
import { userActor } from "@/lib/audit/events";
import { atomically, auditEventForProject, revokedInThisWrite } from "@/lib/audit/store";
import { customerEndpointOrigin } from "@/lib/endpoints/customer-host";
import { createGatewayCredential, revokeCredentialWrites } from "@/lib/gateway-credentials/store";
import { protocolNameOfTarget } from "@/lib/projects/protocol-target";
import { generateSigningKey, managedPrivateKeyJson } from "./verify";

/** Enough for rotation with overlap; a project needing more has lost track of its keys. */
export const MAX_ACTIVE_SIGNING_KEYS = 10;

const keyColumns = {
  id: projectSigningKeys.id,
  kid: projectSigningKeys.kid,
  label: projectSigningKeys.label,
  publicKey: projectSigningKeys.publicKey,
  createdAt: projectSigningKeys.createdAt,
  revokedAt: projectSigningKeys.revokedAt,
};

export type SigningKeySummary = Awaited<ReturnType<typeof listSigningKeys>>[number];

/** The project's keys, newest first, with revoked ones kept for the record. */
export async function listSigningKeys(projectId: string) {
  return db
    .select(keyColumns)
    .from(projectSigningKeys)
    .where(eq(projectSigningKeys.projectId, projectId))
    .orderBy(desc(projectSigningKeys.createdAt), desc(projectSigningKeys.id));
}

/**
 * The key a token names, if it belongs to the project this target addresses,
 * read per request so a revocation applies to the very next call. Revoked
 * keys are returned too, so the caller can refuse their tokens outright.
 */
export async function readSigningKeyForTarget(
  kid: string,
  target: ProtocolDeploymentReleaseTarget,
) {
  const protocolName = protocolNameOfTarget(target);
  if (protocolName === null) return null;
  const [row] = await db
    .select({
      kid: projectSigningKeys.kid,
      projectId: projectSigningKeys.projectId,
      publicKey: projectSigningKeys.publicKey,
      credentialId: projectSigningKeys.credentialId,
      revokedAt: projectSigningKeys.revokedAt,
      protocolName: projects.protocolName,
    })
    .from(projectSigningKeys)
    .innerJoin(projects, eq(projectSigningKeys.projectId, projects.id))
    .where(and(eq(projectSigningKeys.kid, kid), eq(projects.protocolName, protocolName)))
    .limit(1);
  return row ?? null;
}

/**
 * The active keys of the project a target addresses, oldest first, for its
 * public JWKS document (decision 0019 §15). Revoked keys are left out, so
 * they drop from the document as soon as they are revoked.
 */
export async function listActiveSigningKeysForTarget(target: ProtocolDeploymentReleaseTarget) {
  const protocolName = protocolNameOfTarget(target);
  if (protocolName === null) return [];
  return db
    .select({ kid: projectSigningKeys.kid, publicKey: projectSigningKeys.publicKey })
    .from(projectSigningKeys)
    .innerJoin(projects, eq(projectSigningKeys.projectId, projects.id))
    .where(and(eq(projects.protocolName, protocolName), isNull(projectSigningKeys.revokedAt)))
    .orderBy(projectSigningKeys.createdAt, projectSigningKeys.id);
}

/**
 * Creates a key pair for the project and returns its private key, which is
 * never stored and can't be shown again; it carries the project's protocol
 * name and customer origin, so a minting SDK needs only it. Its tokens act under a credential
 * the app owns (like an issuer's) with the roles and scopes given; the
 * tenant comes from each verified token. Returns `"limit"` at
 * {@link MAX_ACTIVE_SIGNING_KEYS} active keys.
 *
 * The cap holds under concurrent creates: the insert is conditional on the
 * count, behind a lock on the project row, in one transaction.
 */
export async function createSigningKey(input: {
  readonly projectId: string;
  readonly label: string;
  readonly roles: readonly string[];
  readonly scopes: readonly string[];
  readonly actorUserId: string;
}) {
  const [active] = await db
    .select({ value: count() })
    .from(projectSigningKeys)
    .where(
      and(eq(projectSigningKeys.projectId, input.projectId), isNull(projectSigningKeys.revokedAt)),
    );
  if ((active?.value ?? 0) >= MAX_ACTIVE_SIGNING_KEYS) return "limit" as const;
  const [project] = await db
    .select({ protocolName: projects.protocolName, endpointSlug: projects.endpointSlug })
    .from(projects)
    .where(eq(projects.id, input.projectId))
    .limit(1);
  if (!project) throw new Error("The project no longer exists.");
  // Before anything is written, so a bad hostname can't leave half a key behind.
  const keyProject = {
    protocolName: project.protocolName,
    endpointOrigin: customerEndpointOrigin(project.endpointSlug),
  };

  const generated = generateSigningKey();
  const actor = userActor(input.actorUserId);
  const credential = await createGatewayCredential({
    projectId: input.projectId,
    createdByUserId: input.actorUserId,
    label: `Signing key ${input.label}`,
    roles: input.roles,
    scopes: input.scopes,
    tenantAuthority: { kind: "trusted-server" },
    managedBy: "signing-key",
  });
  // The credential's token is discarded: only signed tokens act under it.
  try {
    const id = crypto.randomUUID();
    await atomically((executor) => [
      // Creates for one project queue on its row, so each insert below counts
      // the keys committed before it. The count above is only the early answer.
      executor.execute(sql`SELECT id FROM project WHERE id = ${input.projectId} FOR NO KEY UPDATE`),
      executor.execute(sql`
        INSERT INTO project_signing_key (
          id, project_id, kid, label, public_key, credential_id, created_by_user_id
        )
        SELECT ${id}, ${input.projectId}, ${generated.kid}, ${input.label},
          ${generated.publicKey}, ${credential.id}, ${input.actorUserId}
        WHERE (
          SELECT count(*) FROM project_signing_key k
          WHERE k.project_id = ${input.projectId} AND k.revoked_at IS NULL
        ) < ${MAX_ACTIVE_SIGNING_KEYS}
      `),
      executor.execute(
        auditEventForProject({
          projectId: input.projectId,
          actor,
          action: "signing_key.created",
          targetType: "signing_key",
          targetId: id,
          metadata: {
            kid: generated.kid,
            label: input.label,
            projectId: input.projectId,
            roles: [...input.roles],
            scopes: [...input.scopes],
          },
          // Only when the insert above took a slot.
          onlyIf: sql`EXISTS (SELECT 1 FROM project_signing_key k WHERE k.id = ${id})`,
        }),
      ),
    ]);
    const inserted = await db
      .select(keyColumns)
      .from(projectSigningKeys)
      .where(eq(projectSigningKeys.id, id))
      .limit(1);
    // No row: concurrent creates took the last slots first.
    if (inserted.length === 0) throw new ActiveKeyLimitReached();
    const [created] = inserted;
    if (!created) throw new Error("Could not create the signing key.");
    return {
      key: created,
      privateJwk: managedPrivateKeyJson(generated.privateJwk, keyProject),
    };
  } catch (error) {
    await atomically((executor) =>
      revokeCredentialWrites(executor, input.projectId, credential.id, { actor, managed: true }),
    );
    if (error instanceof ActiveKeyLimitReached) return "limit" as const;
    throw error;
  }
}

/** The cap was reached between the early count and the insert; the credential is revoked. */
class ActiveKeyLimitReached extends Error {}

/**
 * Revokes a key and its credential in one transaction. Its tokens are refused
 * from the next request, whatever their `exp`. False when the project has no
 * active key with that id.
 */
export async function revokeSigningKey(projectId: string, keyId: string, actorUserId: string) {
  const [key] = await db
    .select({
      credentialId: projectSigningKeys.credentialId,
      kid: projectSigningKeys.kid,
      label: projectSigningKeys.label,
    })
    .from(projectSigningKeys)
    .where(
      and(
        eq(projectSigningKeys.id, keyId),
        eq(projectSigningKeys.projectId, projectId),
        isNull(projectSigningKeys.revokedAt),
      ),
    )
    .limit(1);
  if (!key) return false;
  const now = new Date();
  const actor = userActor(actorUserId);
  const revoked = await atomically((executor) => [
    executor
      .update(projectSigningKeys)
      .set({ revokedAt: now })
      .where(
        and(
          eq(projectSigningKeys.id, keyId),
          eq(projectSigningKeys.projectId, projectId),
          isNull(projectSigningKeys.revokedAt),
        ),
      )
      .returning({ id: projectSigningKeys.id }),
    ...revokeCredentialWrites(executor, projectId, key.credentialId, { now, actor, managed: true }),
    executor.execute(
      auditEventForProject({
        projectId,
        actor,
        action: "signing_key.revoked",
        targetType: "signing_key",
        targetId: keyId,
        metadata: { kid: key.kid, label: key.label, projectId },
        createdAt: now,
        // Only when the update above revoked it, not a concurrent revocation.
        onlyIf: revokedInThisWrite(
          projectSigningKeys,
          and(eq(projectSigningKeys.id, keyId), eq(projectSigningKeys.projectId, projectId)),
          now,
        ),
      }),
    ),
  ]);
  return revoked.length > 0;
}

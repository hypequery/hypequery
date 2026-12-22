import { and, desc, eq, gt, isNull, ne, sql } from "drizzle-orm";

import { db } from "@/db";
import { deploymentCredentials } from "@/db/schema";
import { SYSTEM_ACTOR, apiKeyActor, userActor, type AuditActor } from "@/lib/audit/events";
import { atomically, auditEventForProject, revokedInThisWrite } from "@/lib/audit/store";
import {
  DEPLOYMENT_CREDENTIAL_SCOPE,
  DEPLOYMENT_CREDENTIAL_TTL_MS,
  hashDeploymentCredentialToken,
  isDeploymentCredentialToken,
  issueDeploymentCredentialToken,
} from "./token";

export type AuthenticatedDeploymentCredential = {
  credentialId: string;
  projectId: string;
  createdByUserId: string;
  scope: string;
  /** `cli` for a member's CLI sign-in, `manual` for a deploy key. */
  kind: string;
};

export async function createDeploymentCredential(input: {
  projectId: string;
  createdByUserId: string;
  label: string;
  kind?: "manual" | "cli";
  now?: Date;
  ttlMs?: number;
  scope?: string;
}) {
  const issued = issueDeploymentCredentialToken();
  const now = input.now ?? new Date();
  const expiresAt = new Date(now.getTime() + (input.ttlMs ?? DEPLOYMENT_CREDENTIAL_TTL_MS));
  const id = crypto.randomUUID();
  const kind = input.kind ?? "manual";
  const scope = input.scope ?? DEPLOYMENT_CREDENTIAL_SCOPE;
  const inserted = await atomically((executor) => [
    executor
      .insert(deploymentCredentials)
      .values({
        id,
        projectId: input.projectId,
        createdByUserId: input.createdByUserId,
        label: input.label,
        kind,
        scope,
        hashedToken: issued.hashedToken,
        tokenPrefix: issued.tokenPrefix,
        expiresAt,
        createdAt: now,
      })
      .returning({
        id: deploymentCredentials.id,
        label: deploymentCredentials.label,
        scope: deploymentCredentials.scope,
        tokenPrefix: deploymentCredentials.tokenPrefix,
        createdAt: deploymentCredentials.createdAt,
        expiresAt: deploymentCredentials.expiresAt,
      }),
    // Deploy keys and CLI sign-ins both issue one; `kind` tells them apart.
    executor.execute(
      auditEventForProject({
        projectId: input.projectId,
        actor: userActor(input.createdByUserId),
        action: "api_key.created",
        targetType: "deployment_credential",
        targetId: id,
        metadata: {
          kind: kind === "manual" ? "deploy" : "cli",
          label: input.label,
          tokenPrefix: issued.tokenPrefix,
          projectId: input.projectId,
          scopes: [scope],
          expiresAt: expiresAt.toISOString(),
        },
        createdAt: now,
      }),
    ),
  ]);
  const credential = inserted[0];
  if (!credential) {
    throw new Error("Could not create the deployment credential.");
  }

  return {
    ...credential,
    token: issued.token,
  };
}

/**
 * Revokes the credential presented as a bearer token. A CLI sign-in signing
 * out is its user's own action; any other key revoking itself (a CI deploy
 * key) is the key's action, recorded with its issuer. False when the token is
 * unknown or already revoked.
 */
export async function revokeDeploymentCredentialToken(token: string, now = new Date()) {
  if (!isDeploymentCredentialToken(token)) return false;
  const [credential] = await db
    .select({
      id: deploymentCredentials.id,
      projectId: deploymentCredentials.projectId,
      createdByUserId: deploymentCredentials.createdByUserId,
      kind: deploymentCredentials.kind,
    })
    .from(deploymentCredentials)
    .where(
      and(
        eq(deploymentCredentials.hashedToken, hashDeploymentCredentialToken(token)),
        isNull(deploymentCredentials.revokedAt),
      ),
    )
    .limit(1);
  if (!credential) return false;
  return revokeDeploymentCredential(credential.projectId, credential.id, {
    now,
    actor:
      credential.kind === "cli"
        ? credential.createdByUserId
          ? userActor(credential.createdByUserId)
          : SYSTEM_ACTOR
        : apiKeyActor(credential.id, credential.createdByUserId),
  });
}

/**
 * Revokes the user's live CLI credentials for the project, except
 * `keepCredentialId`: their earlier CLI sign-ins on a new one, each audited
 * as theirs.
 */
export async function revokePriorCliDeploymentCredentials(input: {
  projectId: string;
  userId: string;
  keepCredentialId?: string;
  now?: Date;
}) {
  const now = input.now ?? new Date();
  const prior = await db
    .select({ id: deploymentCredentials.id })
    .from(deploymentCredentials)
    .where(
      and(
        eq(deploymentCredentials.projectId, input.projectId),
        eq(deploymentCredentials.createdByUserId, input.userId),
        eq(deploymentCredentials.kind, "cli"),
        isNull(deploymentCredentials.revokedAt),
        input.keepCredentialId === undefined
          ? undefined
          : ne(deploymentCredentials.id, input.keepCredentialId),
      ),
    );
  await Promise.all(
    prior.map(({ id }) =>
      revokeDeploymentCredential(input.projectId, id, {
        now,
        actor: userActor(input.userId),
      }),
    ),
  );
}

export async function listDeploymentCredentials(projectId: string) {
  return db
    .select({
      id: deploymentCredentials.id,
      label: deploymentCredentials.label,
      scope: deploymentCredentials.scope,
      tokenPrefix: deploymentCredentials.tokenPrefix,
      createdAt: deploymentCredentials.createdAt,
      expiresAt: deploymentCredentials.expiresAt,
      lastUsedAt: deploymentCredentials.lastUsedAt,
      revokedAt: deploymentCredentials.revokedAt,
    })
    .from(deploymentCredentials)
    .where(
      and(eq(deploymentCredentials.projectId, projectId), eq(deploymentCredentials.kind, "manual")),
    )
    .orderBy(desc(deploymentCredentials.createdAt));
}

/**
 * Revokes a deploy key of this project and records who did it in the
 * same transaction. False when it isn't this project's or already revoked.
 */
export async function revokeDeploymentCredential(
  projectId: string,
  credentialId: string,
  options: { readonly now?: Date; readonly actor?: AuditActor } = {},
) {
  const now = options.now ?? new Date();
  const revoked = await atomically((executor) => [
    executor
      .update(deploymentCredentials)
      .set({ revokedAt: now })
      .where(
        and(
          eq(deploymentCredentials.id, credentialId),
          eq(deploymentCredentials.projectId, projectId),
          isNull(deploymentCredentials.revokedAt),
        ),
      )
      .returning({ id: deploymentCredentials.id }),
    executor.execute(
      auditEventForProject({
        projectId,
        actor: options.actor ?? SYSTEM_ACTOR,
        action: "api_key.revoked",
        targetType: "deployment_credential",
        targetId: credentialId,
        metadata: { projectId },
        storedMetadata: sql`(
          SELECT jsonb_build_object(
            'kind', CASE c.kind WHEN 'manual' THEN 'deploy' ELSE c.kind END,
            'label', c.label, 'tokenPrefix', c.token_prefix
          )
          FROM deployment_credential c WHERE c.id = ${credentialId}
        )`,
        createdAt: now,
        // Only when the update above revoked it, not an earlier revocation.
        onlyIf: revokedInThisWrite(
          deploymentCredentials,
          and(
            eq(deploymentCredentials.id, credentialId),
            eq(deploymentCredentials.projectId, projectId),
          ),
          now,
        ),
      }),
    ),
  ]);
  return revoked.length > 0;
}

export async function authenticateDeploymentCredential(
  token: string,
  now = new Date(),
): Promise<AuthenticatedDeploymentCredential | null> {
  if (!isDeploymentCredentialToken(token)) return null;

  const authenticated = await db
    .update(deploymentCredentials)
    .set({ lastUsedAt: now })
    .where(
      and(
        eq(deploymentCredentials.hashedToken, hashDeploymentCredentialToken(token)),
        isNull(deploymentCredentials.revokedAt),
        gt(deploymentCredentials.expiresAt, now),
      ),
    )
    .returning({
      credentialId: deploymentCredentials.id,
      projectId: deploymentCredentials.projectId,
      createdByUserId: deploymentCredentials.createdByUserId,
      scope: deploymentCredentials.scope,
      kind: deploymentCredentials.kind,
    });

  return authenticated[0] ?? null;
}

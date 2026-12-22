import type { ProtocolDeploymentReleaseTarget } from "@hypequery/protocol";
import { and, eq, ne, sql } from "drizzle-orm";
import { db } from "@/db";
import {
  embedJwtIssuers,
  embedOidcClients,
  legacyEnvironmentBindings,
  projects,
  tenantMcpGrants,
} from "@/db/schema";
import { userActor } from "@/lib/audit/events";
import { atomically, auditEventForProject } from "@/lib/audit/store";
import type { EncryptedSecretPayload, SecretCipher } from "@/lib/secrets/cipher";
import { protocolNameOfTarget } from "@/lib/projects/protocol-target";
import { decryptBoundSecret, encryptBoundSecret } from "@/lib/secrets/bound-context";
import { secretCipherForRuntime } from "@/lib/secrets/runtime-cipher";
import { revokeTenantMcpGrantWrites, type TenantMcpRevocationReason } from "./grant-store";
import { defaultOidcScopes, type EmbedOidcClientInput } from "./oidc-client-schemas";
import type { OidcProviderMetadata } from "./oidc-discovery";

/** Binds the encrypted client secret to its project and purpose. */
const OIDC_CLIENT_SECRET_CONTEXT = "embed-oidc-client-secret:";
/** Binds the provider's refresh token, at rest on a sign-in and its grant, to its project. */
const UPSTREAM_REFRESH_CONTEXT = "tenant-mcp-upstream-refresh:";

/** The provider's refresh token, encrypted for the project's sign-ins and grants. */
export function encryptUpstreamRefreshToken(
  cipher: SecretCipher,
  projectId: string,
  refreshToken: string,
): Promise<EncryptedSecretPayload> {
  return encryptBoundSecret(cipher, refreshToken, {
    prefix: UPSTREAM_REFRESH_CONTEXT,
    projectId,
  });
}

/** The project a sign-in belongs to, and the legacy environment that became it. */
export type TenantSignInOwner = Pick<TenantSignIn, "projectId" | "legacyEnvironmentId">;

/**
 * A stored provider refresh token, under the context recorded with it, which
 * must be the owning project's (see `bound-context`).
 */
export function decryptUpstreamRefreshToken(
  cipher: SecretCipher,
  { projectId, legacyEnvironmentId }: TenantSignInOwner,
  payload: EncryptedSecretPayload,
): Promise<string> {
  return decryptBoundSecret(cipher, payload, {
    prefix: UPSTREAM_REFRESH_CONTEXT,
    projectId,
    legacyEnvironmentId,
  });
}

/** What members may read back: never the secret. */
const publicColumns = {
  id: embedOidcClients.id,
  issuer: embedOidcClients.issuer,
  clientId: embedOidcClients.clientId,
  scopes: embedOidcClients.scopes,
  authorizationEndpoint: embedOidcClients.authorizationEndpoint,
  tokenEndpoint: embedOidcClients.tokenEndpoint,
  jwksUri: embedOidcClients.jwksUri,
  revision: embedOidcClients.revision,
  updatedAt: embedOidcClients.updatedAt,
};

export type EmbedOidcClientView = NonNullable<Awaited<ReturnType<typeof readEmbedOidcClient>>>;

/** The JWT issuer whose claim mapping sign-in reuses is missing. */
export class EmbedOidcPrerequisiteError extends Error {}

export async function readEmbedOidcClient(projectId: string) {
  const [row] = await db
    .select(publicColumns)
    .from(embedOidcClients)
    .where(eq(embedOidcClients.projectId, projectId))
    .limit(1);
  return row ?? null;
}

/**
 * Creates the project's OIDC sign-in, or replaces it at
 * `expectedRevision`. Returns `"exists"`, `"stale"`, `"secret-required"` or
 * null (nothing to replace) instead of a row when it can't.
 *
 * Grants issued by a different provider end when the issuer changes: the
 * same subject at another issuer is another person.
 */
export async function saveEmbedOidcClient(
  projectId: string,
  input: EmbedOidcClientInput,
  provider: OidcProviderMetadata,
  actorUserId: string,
  cipher: SecretCipher = secretCipherForRuntime(),
) {
  const [issuer] = await db
    .select({ id: embedJwtIssuers.id })
    .from(embedJwtIssuers)
    .where(eq(embedJwtIssuers.projectId, projectId))
    .limit(1);
  if (!issuer) throw new EmbedOidcPrerequisiteError();

  const secret =
    input.clientSecret === undefined
      ? undefined
      : await encryptBoundSecret(cipher, input.clientSecret, {
          prefix: OIDC_CLIENT_SECRET_CONTEXT,
          projectId,
        });
  const values = {
    jwtIssuerId: issuer.id,
    issuer: provider.issuer,
    authorizationEndpoint: provider.authorizationEndpoint,
    tokenEndpoint: provider.tokenEndpoint,
    jwksUri: provider.jwksUri,
    idTokenAlgorithms: [...provider.idTokenAlgorithms],
    tokenEndpointAuthMethod: provider.tokenEndpointAuthMethod,
    clientId: input.clientId,
    scopes: [...(input.scopes ?? defaultOidcScopes(provider.offlineAccess))],
  };

  if (input.expectedRevision === undefined) {
    if (!secret) return "secret-required" as const;
    const [created] = await db
      .insert(embedOidcClients)
      .values({ projectId, ...values, clientSecret: secret })
      .onConflictDoNothing({ target: embedOidcClients.projectId })
      .returning(publicColumns);
    return created ?? ("exists" as const);
  }

  const [updated] = await db
    .update(embedOidcClients)
    .set({
      ...values,
      ...(secret ? { clientSecret: secret } : {}),
      revision: sql`${embedOidcClients.revision} + 1`,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(embedOidcClients.projectId, projectId),
        eq(embedOidcClients.revision, input.expectedRevision),
      ),
    )
    .returning(publicColumns);
  if (!updated) {
    return (await readEmbedOidcClient(projectId)) ? ("stale" as const) : null;
  }
  await endGrantsFromOtherIssuers(projectId, updated.issuer, actorUserId);
  return updated;
}

async function endGrantsFromOtherIssuers(projectId: string, issuer: string, actorUserId: string) {
  await atomically((executor) =>
    revokeTenantMcpGrantWrites(executor, projectId, ne(tenantMcpGrants.issuer, issuer), {
      actor: userActor(actorUserId),
      reason: "provider-changed",
      now: new Date(),
    }),
  );
}

/**
 * Removes OIDC sign-in. Its grants and their tokens go with it (they cascade),
 * so every tenant MCP connection ends at once; that is audited when any were
 * live.
 */
export async function deleteEmbedOidcClient(projectId: string, actorUserId: string) {
  const current = await readEmbedOidcClient(projectId);
  if (!current) return false;
  const now = new Date();
  const deleted = await atomically((executor) => [
    executor
      .delete(embedOidcClients)
      .where(and(eq(embedOidcClients.projectId, projectId), eq(embedOidcClients.id, current.id)))
      .returning({ id: embedOidcClients.id }),
    executor.execute(
      auditEventForProject({
        projectId,
        actor: userActor(actorUserId),
        action: "tenant_mcp.grant_revoked",
        targetType: "embed_oidc_client",
        targetId: current.id,
        metadata: { reason: "sign-in-removed" satisfies TenantMcpRevocationReason },
        createdAt: now,
      }),
    ),
  ]);
  return deleted.length > 0;
}

/**
 * Everything the tenant authorization server needs for one customer origin,
 * read per request: the provider, the app's client there, and the JWT issuer
 * mapping and credential sign-ins act with. Null when sign-in isn't
 * configured, or the issuer it relies on is gone.
 */
export async function readTenantSignIn(target: ProtocolDeploymentReleaseTarget) {
  const protocolName = protocolNameOfTarget(target);
  if (protocolName === null) return null;
  const [row] = await db
    .select({
      projectId: embedOidcClients.projectId,
      /** Pre-track-X secrets of this project are bound to this environment. */
      legacyEnvironmentId: legacyEnvironmentBindings.environmentId,
      oidcClientId: embedOidcClients.id,
      issuer: embedOidcClients.issuer,
      authorizationEndpoint: embedOidcClients.authorizationEndpoint,
      tokenEndpoint: embedOidcClients.tokenEndpoint,
      jwksUri: embedOidcClients.jwksUri,
      idTokenAlgorithms: embedOidcClients.idTokenAlgorithms,
      tokenEndpointAuthMethod: embedOidcClients.tokenEndpointAuthMethod,
      clientId: embedOidcClients.clientId,
      clientSecret: embedOidcClients.clientSecret,
      scopes: embedOidcClients.scopes,
      credentialId: embedJwtIssuers.credentialId,
      mapping: {
        subjectClaim: embedJwtIssuers.subjectClaim,
        tenantClaim: embedJwtIssuers.tenantClaim,
        permissionSetClaim: embedJwtIssuers.permissionSetClaim,
        defaultPermissionSetId: embedJwtIssuers.defaultPermissionSetId,
        constraintsClaim: embedJwtIssuers.constraintsClaim,
      },
    })
    .from(embedOidcClients)
    .innerJoin(
      embedJwtIssuers,
      and(
        eq(embedJwtIssuers.id, embedOidcClients.jwtIssuerId),
        eq(embedJwtIssuers.projectId, embedOidcClients.projectId),
      ),
    )
    .innerJoin(projects, eq(embedOidcClients.projectId, projects.id))
    .leftJoin(legacyEnvironmentBindings, eq(legacyEnvironmentBindings.projectId, projects.id))
    .where(eq(projects.protocolName, protocolName))
    .limit(1);
  return row ?? null;
}

export type TenantSignIn = NonNullable<Awaited<ReturnType<typeof readTenantSignIn>>>;

export function decryptOidcClientSecret(
  signIn: Pick<TenantSignIn, "projectId" | "legacyEnvironmentId" | "clientSecret">,
  cipher: SecretCipher = secretCipherForRuntime(),
): Promise<string> {
  return decryptBoundSecret(cipher, signIn.clientSecret as EncryptedSecretPayload, {
    prefix: OIDC_CLIENT_SECRET_CONTEXT,
    projectId: signIn.projectId,
    legacyEnvironmentId: signIn.legacyEnvironmentId,
  });
}

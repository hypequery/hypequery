import type { ProtocolDeploymentReleaseTarget } from "@hypequery/protocol";
import type { JWTVerifyGetKey } from "jose";
import {
  resolveEmbedPrincipal,
  type EmbedAuthentication,
  type EmbedAuthenticationDependencies,
} from "@/lib/embed-tokens/authenticate";
import type { EmbedJwtIssuer } from "./store";
import { verifyCustomerJwtWithReason } from "./verify";

export interface CustomerJwtDependencies extends EmbedAuthenticationDependencies {
  readonly readIssuer?: (target: ProtocolDeploymentReleaseTarget) => Promise<EmbedJwtIssuer | null>;
  readonly keysFor?: (jwksUri: string) => JWTVerifyGetKey;
  readonly findPermissionSetId?: (projectId: string, name: string) => Promise<string | null>;
}

/**
 * Resolves a customer-issued end-user JWT into the same
 * principal a hypequery-minted token for the same claims would get.
 */
export async function authenticateCustomerJwt(
  token: string,
  target: ProtocolDeploymentReleaseTarget,
  assertedTenant: string | undefined,
  dependencies: CustomerJwtDependencies = {},
): Promise<EmbedAuthentication> {
  const readIssuer =
    dependencies.readIssuer ??
    (async (t: ProtocolDeploymentReleaseTarget) =>
      (await import("./store")).readEmbedJwtIssuerForTarget(t));
  const issuer = await readIssuer(target);
  if (!issuer) return { ok: false, reason: "unauthenticated" };

  const keysFor = dependencies.keysFor ?? (await import("./jwks")).embedJwksCache;
  const verified = await verifyCustomerJwtWithReason(
    token,
    issuer,
    keysFor(issuer.jwksUri),
    dependencies.now,
  );
  if (!verified.ok) {
    // Only a token signed by this project's own keys names a cause;
    // the caller sees the same 401 either way.
    return verified.refusal
      ? {
          ok: false,
          reason: "unauthenticated",
          refusal: {
            code: verified.refusal.code,
            projectId: issuer.projectId,
            credentialId: issuer.credentialId,
            tenantId: verified.refusal.tenantId,
            subject: verified.refusal.subject,
          },
        }
      : { ok: false, reason: "unauthenticated" };
  }
  const claims = verified.claims;

  let permissionSetId = issuer.defaultPermissionSetId;
  if (claims.permissionSetName !== null) {
    const findPermissionSetId =
      dependencies.findPermissionSetId ??
      (async (projectId: string, name: string) =>
        (
          await (
            await import("@/lib/embed-access/store")
          ).findEmbedPermissionSetByName(projectId, name)
        )?.id ?? null);
    permissionSetId = await findPermissionSetId(issuer.projectId, claims.permissionSetName);
  }
  if (permissionSetId === null) {
    return {
      ok: false,
      reason: "tenant-forbidden",
      refusal: {
        code: "HQ_CLOUD_ACCESS_PERMISSION_SET_MISSING",
        projectId: issuer.projectId,
        credentialId: issuer.credentialId,
        tenantId: claims.tenantId,
        subject: claims.subject,
      },
    };
  }

  return resolveEmbedPrincipal(
    {
      credentialId: issuer.credentialId,
      subject: claims.subject,
      tenantId: claims.tenantId,
      permissionSetId,
      constraints: claims.constraints,
      projectId: issuer.projectId,
    },
    target,
    assertedTenant,
    dependencies,
  );
}

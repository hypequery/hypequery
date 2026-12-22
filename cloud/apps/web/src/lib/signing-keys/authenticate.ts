import type { ProtocolDeploymentReleaseTarget } from "@hypequery/protocol";
import {
  resolveEmbedPrincipal,
  type EmbedAuthentication,
  type EmbedAuthenticationDependencies,
} from "@/lib/embed-tokens/authenticate";
import { protocolNameOfTarget } from "@/lib/projects/protocol-target";
import type { readSigningKeyForTarget } from "./store";
import { signingKeyAudience, signingKeyIdOf, verifySigningKeyJwt } from "./verify";

export interface SigningKeyDependencies extends EmbedAuthenticationDependencies {
  readonly readKey?: typeof readSigningKeyForTarget;
  readonly findPermissionSetId?: (projectId: string, name: string) => Promise<string | null>;
}

/**
 * Resolves a JWT signed with one of the project's managed keys
 * (decision 0019 §15) into the same principal a customer JWT or a minted
 * token for the same claims would get.
 *
 * Returns null when the token names none of this project's keys, so the
 * caller hands it to the customer-JWT issuer path unchanged. A token
 * naming one of its revoked keys is refused here, not passed on.
 */
export async function authenticateSigningKeyJwt(
  token: string,
  target: ProtocolDeploymentReleaseTarget,
  assertedTenant: string | undefined,
  dependencies: SigningKeyDependencies = {},
): Promise<EmbedAuthentication | null> {
  const kid = signingKeyIdOf(token);
  const protocolName = protocolNameOfTarget(target);
  if (kid === null || protocolName === null) return null;

  const readKey =
    dependencies.readKey ??
    (async (...args: Parameters<typeof readSigningKeyForTarget>) =>
      (await import("./store")).readSigningKeyForTarget(...args));
  const key = await readKey(kid, target);
  if (!key) return null;
  if (key.revokedAt !== null) return { ok: false, reason: "unauthenticated" };

  const claims = await verifySigningKeyJwt(
    token,
    key,
    signingKeyAudience(protocolName),
    dependencies.now,
  );
  if (!claims || claims.permissionSetName === null) {
    return { ok: false, reason: "unauthenticated" };
  }

  const findPermissionSetId =
    dependencies.findPermissionSetId ??
    (async (projectId: string, name: string) =>
      (
        await (
          await import("@/lib/embed-access/store")
        ).findEmbedPermissionSetByName(projectId, name)
      )?.id ?? null);
  const permissionSetId = await findPermissionSetId(key.projectId, claims.permissionSetName);
  if (permissionSetId === null) return { ok: false, reason: "tenant-forbidden" };

  return resolveEmbedPrincipal(
    {
      credentialId: key.credentialId,
      subject: claims.subject,
      tenantId: claims.tenantId,
      permissionSetId,
      constraints: claims.constraints,
    },
    target,
    assertedTenant,
    dependencies,
  );
}

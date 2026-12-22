import { findEmbedPermissionSetByName } from "@/lib/embed-access/store";
import { embedJwksCache } from "@/lib/embed-jwt/jwks";
import type { SecretCipher } from "@/lib/secrets/cipher";
import { verifyTenantIdToken, type TenantIdTokenClaims } from "./id-token";
import { decryptOidcClientSecret, type TenantSignIn } from "./oidc-client-store";
import type { UpstreamClient } from "./upstream";

/**
 * What the sign-in callback and refresh both ask of the customer's provider,
 * under one project's OIDC sign-in: the app's client there, its ID tokens, and
 * the permission set those name.
 */

/** The app's client at the customer's provider, with its secret decrypted. */
export async function upstreamClient(
  signIn: TenantSignIn,
  cipher: SecretCipher,
): Promise<UpstreamClient> {
  return {
    tokenEndpoint: signIn.tokenEndpoint,
    clientId: signIn.clientId,
    clientSecret: await decryptOidcClientSecret(signIn, cipher),
    tokenEndpointAuthMethod: signIn.tokenEndpointAuthMethod,
  };
}

/**
 * An ID token from the provider, verified against the sign-in's issuer,
 * client, algorithms and key set, and mapped as its JWT issuer maps claims.
 * `nonce` is the one sent with the sign-in; null for a refresh, which sends
 * none. Null when it doesn't verify or names no user or tenant;
 * `"keys-unavailable"` when the provider's keys couldn't be read to tell.
 */
export function verifySignInIdToken(
  signIn: TenantSignIn,
  idToken: string,
  nonce: string | null,
): Promise<TenantIdTokenClaims | "keys-unavailable" | null> {
  return verifyTenantIdToken(
    idToken,
    {
      issuer: signIn.issuer,
      clientId: signIn.clientId,
      algorithms: signIn.idTokenAlgorithms,
      nonce,
    },
    signIn.mapping,
    embedJwksCache(signIn.jwksUri),
  );
}

/**
 * The permission set verified claims name: the issuer's default when they
 * name none, or null when the one they name isn't set up in the project.
 */
export async function permissionSetIdForClaims(
  signIn: TenantSignIn,
  claims: TenantIdTokenClaims,
): Promise<string | null> {
  return claims.permissionSetName === null
    ? signIn.mapping.defaultPermissionSetId
    : ((await findEmbedPermissionSetByName(signIn.projectId, claims.permissionSetName))?.id ??
        null);
}

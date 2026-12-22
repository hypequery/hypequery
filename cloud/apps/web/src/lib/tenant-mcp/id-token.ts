import { errors as joseErrors, jwtVerify, type JWTPayload, type JWTVerifyGetKey } from "jose";
import {
  readCustomerClaims,
  type CustomerClaimMapping,
  type CustomerJwtClaims,
} from "@/lib/embed-jwt/verify";
import { constantTimeEqual } from "./tokens";

const CLOCK_TOLERANCE_SECONDS = 30;
/** An ID token from a code just exchanged is seconds old; anything older is a replay. */
const MAX_ID_TOKEN_AGE_SECONDS = 10 * 60;
const MAX_ID_TOKEN_LENGTH = 16_384;
const MAX_LABEL_LENGTH = 200;

export type IdTokenExpectations = {
  readonly issuer: string;
  /** Our client ID at the customer's provider: the token's audience. */
  readonly clientId: string;
  readonly algorithms: readonly string[];
  /** The nonce sent with the authorization request, or null on refresh (Core §12.2). */
  readonly nonce: string | null;
};

export type TenantIdTokenClaims = CustomerJwtClaims & {
  /** Email, name or username, for Admins to recognise the user; never authority. */
  readonly label: string | null;
};

function labelOf(payload: JWTPayload): string | null {
  for (const name of ["email", "name", "preferred_username"]) {
    const value = Object.hasOwn(payload, name) ? payload[name] : undefined;
    if (typeof value === "string" && value.trim()) {
      return value.trim().slice(0, MAX_LABEL_LENGTH);
    }
  }
  return null;
}

/**
 * Verifies an ID token from the customer's provider (OpenID Connect Core
 * §3.1.3.7): signature from its published keys with an asymmetric algorithm,
 * exact issuer, our client ID as audience (and as `azp` when there are
 * others), the nonce we sent, unexpired and freshly issued. Then reads the end
 * user with the project's JWT issuer mapping. Null for anything else, except
 * `"keys-unavailable"` when the provider's keys couldn't be fetched or don't
 * yet include the token's: that says nothing about the token or its user.
 */
export async function verifyTenantIdToken(
  idToken: string,
  expected: IdTokenExpectations,
  mapping: CustomerClaimMapping,
  keys: JWTVerifyGetKey,
  now = new Date(),
): Promise<TenantIdTokenClaims | "keys-unavailable" | null> {
  if (idToken.length > MAX_ID_TOKEN_LENGTH) return null;
  let payload: JWTPayload;
  try {
    ({ payload } = await jwtVerify(idToken, keys, {
      algorithms: [...expected.algorithms],
      issuer: expected.issuer,
      audience: expected.clientId,
      requiredClaims: ["exp", "iat", "sub"],
      clockTolerance: CLOCK_TOLERANCE_SECONDS,
      currentDate: now,
    }));
  } catch (error) {
    // jose throws its own errors about a token; any other came from loading the keys.
    return error instanceof joseErrors.JOSEError && !(error instanceof joseErrors.JWKSNoMatchingKey)
      ? null
      : "keys-unavailable";
  }
  const audiences = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
  const azp = Object.hasOwn(payload, "azp") ? payload.azp : undefined;
  if (azp !== undefined && azp !== expected.clientId) return null;
  if (audiences.length > 1 && azp !== expected.clientId) return null;

  if (expected.nonce !== null) {
    const nonce = Object.hasOwn(payload, "nonce") ? payload.nonce : undefined;
    if (typeof nonce !== "string" || !constantTimeEqual(nonce, expected.nonce)) return null;
  }
  const nowSeconds = Math.floor(now.getTime() / 1_000);
  const issuedAt = payload.iat ?? 0;
  if (
    issuedAt > nowSeconds + CLOCK_TOLERANCE_SECONDS ||
    issuedAt < nowSeconds - MAX_ID_TOKEN_AGE_SECONDS
  ) {
    return null;
  }

  const claims = readCustomerClaims(payload, mapping);
  return claims ? { ...claims, label: labelOf(payload) } : null;
}

import { createPublicKey, generateKeyPairSync, randomBytes, type KeyObject } from "node:crypto";
import {
  decodeProtectedHeader,
  errors as joseErrors,
  jwtVerify,
  type JWTHeaderParameters,
  type JWTPayload,
} from "jose";
import {
  readCustomerClaims,
  type CustomerClaimMapping,
  type CustomerJwtClaims,
} from "@/lib/embed-jwt/verify";

/**
 * Managed signing keys (decision 0019 §15): Ed25519 pairs the app
 * generates for a customer's backend to sign agent tokens with, locally.
 * This module is pure: key generation, the token's audience and its checks.
 */

/** Marks a managed key's `kid`, so other JWTs skip the key lookup entirely. */
const KID_PREFIX = "hqsk_";
const KID_PATTERN = /^hqsk_[A-Za-z0-9_-]{22}$/;
/** An Ed25519 public key is 32 bytes: 43 base64url characters. */
const PUBLIC_KEY_PATTERN = /^[A-Za-z0-9_-]{43}$/;

/** Longest lifetime (`exp` − `iat`) a managed-key token may have. */
export const SIGNING_KEY_TOKEN_MAX_LIFETIME_SECONDS = 15 * 60;
/** Both names for Ed25519 signatures (RFC 8037 and RFC 9864); nothing else verifies. */
export const SIGNING_KEY_ALGORITHMS = ["EdDSA", "Ed25519"] as const;
const CLOCK_TOLERANCE_SECONDS = 30;

/**
 * The claims a managed-key token carries. They are fixed, not mapped as an
 * issuer's are, so the minting SDKs need no configuration. The
 * permission set is required: a managed key has no default to fall back to.
 */
export const SIGNING_KEY_CLAIMS = Object.freeze({
  subjectClaim: "sub",
  tenantClaim: "tenant",
  permissionSetClaim: "permission_set",
  defaultPermissionSetId: null,
  constraintsClaim: "constraints",
} satisfies CustomerClaimMapping);

/** Binds a token to one project, as `hqemb_` tokens are bound by theirs. */
export function signingKeyAudience(protocolName: string) {
  return `hypequery-agent:${protocolName}`;
}

/** What a minter needs besides the private key: the audience, claim names and ceiling. */
export function signingKeyTokenShape(protocolName: string) {
  return {
    audience: signingKeyAudience(protocolName),
    claims: {
      subject: SIGNING_KEY_CLAIMS.subjectClaim,
      tenant: SIGNING_KEY_CLAIMS.tenantClaim,
      permissionSet: SIGNING_KEY_CLAIMS.permissionSetClaim,
      constraints: SIGNING_KEY_CLAIMS.constraintsClaim,
    },
    maxLifetimeSeconds: SIGNING_KEY_TOKEN_MAX_LIFETIME_SECONDS,
  };
}

export function isSigningKeyId(kid: unknown): kid is string {
  return typeof kid === "string" && KID_PATTERN.test(kid);
}

/** The managed key a JWT names, read from its unverified header; null for any other JWT. */
export function signingKeyIdOf(token: string): string | null {
  try {
    const { kid } = decodeProtectedHeader(token);
    return isSigningKeyId(kid) ? kid : null;
  } catch {
    return null;
  }
}

export interface GeneratedSigningKey {
  readonly kid: string;
  /** The public key's JWK `x`, the only part the app stores. */
  readonly publicKey: string;
  /** The private key as a JWK, with its `kid` and `alg`: shown to the member once. */
  readonly privateJwk: {
    readonly kty: "OKP";
    readonly crv: "Ed25519";
    readonly x: string;
    readonly d: string;
    readonly kid: string;
    readonly alg: "EdDSA";
    readonly use: "sig";
  };
}

/**
 * The private key JSON a member copies once: the private JWK plus two
 * the app's members so a minting SDK (`mintAgentToken`) needs nothing
 * else. `hq_project` is the project's protocol name (the audience is
 * `hypequery-agent:<hq_project>`) and `hq_endpoint` its customer origin, whose
 * `/mcp` serves tenant MCP. JWK parsers ignore members they don't know, so
 * the JSON still imports as an ordinary Ed25519 key. Never stored.
 */
export type ManagedPrivateKeyJson = GeneratedSigningKey["privateJwk"] & {
  readonly hq_project: string;
  readonly hq_endpoint: string;
};

export function managedPrivateKeyJson(
  privateJwk: GeneratedSigningKey["privateJwk"],
  project: { readonly protocolName: string; readonly endpointOrigin: string },
): ManagedPrivateKeyJson {
  return { ...privateJwk, hq_project: project.protocolName, hq_endpoint: project.endpointOrigin };
}

export function generateSigningKey(): GeneratedSigningKey {
  const kid = `${KID_PREFIX}${randomBytes(16).toString("base64url")}`;
  const { privateKey } = generateKeyPairSync("ed25519");
  const jwk = privateKey.export({ format: "jwk" });
  if (typeof jwk.x !== "string" || typeof jwk.d !== "string") {
    throw new Error("Could not export the generated key.");
  }
  return {
    kid,
    publicKey: jwk.x,
    privateJwk: { kty: "OKP", crv: "Ed25519", x: jwk.x, d: jwk.d, kid, alg: "EdDSA", use: "sig" },
  };
}

/** The public JWK for a stored key, as a JWKS document would list it. */
export function publicSigningJwk(key: { readonly kid: string; readonly publicKey: string }) {
  return {
    kty: "OKP" as const,
    crv: "Ed25519" as const,
    x: key.publicKey,
    kid: key.kid,
    alg: "EdDSA" as const,
    use: "sig" as const,
  };
}

function publicKeyObject(publicKey: string): KeyObject | null {
  if (!PUBLIC_KEY_PATTERN.test(publicKey)) return null;
  try {
    return createPublicKey({ key: { kty: "OKP", crv: "Ed25519", x: publicKey }, format: "jwk" });
  } catch {
    return null;
  }
}

/**
 * Verifies a token signed with one managed key: an Ed25519 signature by that
 * key (no other algorithm, so neither `none` nor a symmetric algorithm can
 * pass), the project's audience, `sub`, `iat` and `exp` present, a lifetime
 * of at most 15 minutes and an `iat` not in the future. Returns the end user
 * it names, or null for anything else.
 */
export async function verifySigningKeyJwt(
  token: string,
  key: { readonly kid: string; readonly publicKey: string },
  audience: string,
  now = new Date(),
): Promise<CustomerJwtClaims | null> {
  const verifier = publicKeyObject(key.publicKey);
  if (!verifier) return null;
  let payload: JWTPayload;
  try {
    ({ payload } = await jwtVerify(
      token,
      (header: JWTHeaderParameters) => {
        if (header.kid !== key.kid) throw new joseErrors.JWKSNoMatchingKey();
        return verifier;
      },
      {
        algorithms: [...SIGNING_KEY_ALGORITHMS],
        audience,
        requiredClaims: ["sub", "iat", "exp"],
        maxTokenAge: SIGNING_KEY_TOKEN_MAX_LIFETIME_SECONDS,
        clockTolerance: CLOCK_TOLERANCE_SECONDS,
        currentDate: now,
      },
    ));
  } catch {
    return null;
  }
  const nowSeconds = Math.floor(now.getTime() / 1_000);
  const issuedAt = payload.iat;
  const expiresAt = payload.exp;
  if (typeof issuedAt !== "number" || typeof expiresAt !== "number") return null;
  // A token claiming a future `iat` would otherwise stretch its lifetime.
  if (issuedAt > nowSeconds + CLOCK_TOLERANCE_SECONDS) return null;
  if (expiresAt - issuedAt > SIGNING_KEY_TOKEN_MAX_LIFETIME_SECONDS) return null;
  return readCustomerClaims(payload, SIGNING_KEY_CLAIMS);
}

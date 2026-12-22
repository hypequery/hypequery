import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { defineBearerToken, type BearerTokenKind } from "@/lib/secrets/bearer-token";
import { pkceS256Challenge } from "@/lib/secrets/pkce";

/**
 * The secrets the tenant authorization server hands out. Each is 32
 * random bytes behind a prefix that says what it is, and only a domain-
 * separated SHA-256 of it is stored, so one kind can never be presented as
 * another and a database read yields nothing usable.
 */
export const TENANT_MCP_SECRET_PREFIXES = {
  /** MCP access token, ten minutes. */
  access: "hqmcu_",
  /** Rotating refresh token. */
  refresh: "hqmcr_",
  /** Single-use authorization code, one minute. */
  code: "hqmcc_",
  /** A registered confidential client's secret. */
  clientSecret: "hqmcs_",
  /** The cookie that binds a sign-in to the browser that approved it. */
  browser: "hqmcb_",
  /** The `state` sent to the customer's provider. */
  upstreamState: "hqmcx_",
} as const;

export type TenantMcpSecretKind = keyof typeof TENANT_MCP_SECRET_PREFIXES;

/** Each kind is hashed under its own domain, so one kind's digest never matches another's. */
const SECRET_KINDS = Object.fromEntries(
  Object.entries(TENANT_MCP_SECRET_PREFIXES).map(([kind, marker]) => [
    kind,
    defineBearerToken({
      marker,
      hashDomain: `hypequery:tenant-mcp:${kind}:v1\0`,
      name: "Tenant MCP secret",
    }),
  ]),
) as Record<TenantMcpSecretKind, BearerTokenKind>;

export function hashTenantMcpSecret(kind: TenantMcpSecretKind, secret: string): string {
  return SECRET_KINDS[kind].hash(secret);
}

export function issueTenantMcpSecret(
  kind: TenantMcpSecretKind,
  entropy?: Uint8Array,
): { readonly secret: string; readonly hash: string } {
  const { token, hash } = SECRET_KINDS[kind].issue(entropy);
  return Object.freeze({ secret: token, hash });
}

/** Whether `value` has the exact shape of a secret of this kind. */
export function isTenantMcpSecret(kind: TenantMcpSecretKind, value: string): boolean {
  return SECRET_KINDS[kind].is(value);
}

/** Compares two strings without leaking where they differ. */
export function constantTimeEqual(a: string, b: string): boolean {
  const left = createHash("sha256").update(a).digest();
  const right = createHash("sha256").update(b).digest();
  return timingSafeEqual(left, right) && a.length === b.length;
}

/**
 * The PKCE verifier and nonce for the round trip to the customer's provider,
 * derived from that request's `state` with a server key rather than stored.
 * Knowing the state (it travels in the browser) reveals neither.
 */
export function upstreamRequestSecrets(serverKey: string, upstreamState: string) {
  const derive = (purpose: string) =>
    createHmac("sha256", serverKey)
      .update(`hypequery:tenant-mcp:upstream-${purpose}:v1\0${upstreamState}`)
      .digest("base64url");
  const codeVerifier = derive("pkce");
  return Object.freeze({
    codeVerifier,
    codeChallenge: pkceS256Challenge(codeVerifier),
    nonce: derive("nonce"),
  });
}

import { createHash, timingSafeEqual } from "node:crypto";

/**
 * PKCE with S256 (RFC 7636), for every authorization server the app runs: the
 * CLI's loopback sign-in, tenant MCP sign-in and the app's customer sign-in.
 */

/** RFC 7636 §4.1: 43 to 128 unreserved characters. */
const VERIFIER = /^[A-Za-z0-9._~-]{43,128}$/;
/** An S256 challenge is the base64url of a SHA-256: 43 characters, unpadded. */
const S256_CHALLENGE = /^[A-Za-z0-9_-]{43}$/;

export function isPkceS256Challenge(value: string | null): value is string {
  return value !== null && S256_CHALLENGE.test(value);
}

export function isPkceVerifier(value: string | null): value is string {
  return value !== null && VERIFIER.test(value);
}

export function pkceS256Challenge(verifier: string): string {
  return createHash("sha256").update(verifier).digest("base64url");
}

/**
 * The verifier hashes to the challenge stored at authorization. Both must
 * have their exact shape, so the comparison is always of two 43-character
 * strings and never leaks where they differ.
 */
export function verifyPkceS256(verifier: string | null, challenge: string): boolean {
  if (!isPkceVerifier(verifier) || !isPkceS256Challenge(challenge)) return false;
  return timingSafeEqual(Buffer.from(pkceS256Challenge(verifier)), Buffer.from(challenge));
}

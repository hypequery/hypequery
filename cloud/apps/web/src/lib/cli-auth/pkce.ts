import { randomBytes } from "node:crypto";

import { defineBearerToken } from "@/lib/secrets/bearer-token";

const authorizationCode = defineBearerToken({
  marker: "hqac_v1_",
  hashDomain: "hypequery:cli-authorization-code:v1\0",
  name: "CLI authorization code",
});
const STATE_PATTERN = /^[A-Za-z0-9._~-]{16,128}$/;
// Base64url only. The handle travels as a callbackURL query value through
// sign-in, so it must stay inside the character set Better Auth allows there.
const AUTHORIZATION_REQUEST_PATTERN = /^[A-Za-z0-9_-]{43}$/;

export const CLI_AUTHORIZATION_CODE_TTL_MS = 5 * 60 * 1_000;
// Matches the CLI's own login timeout. A parked request outliving the terminal
// that created it is only a row waiting to be swept.
export const CLI_AUTHORIZATION_REQUEST_TTL_MS = 5 * 60 * 1_000;
export const CLI_ACCESS_TOKEN_TTL_MS = 12 * 60 * 60 * 1_000;

export function issueCliAuthorizationCode(entropy?: Uint8Array) {
  const { token, hash } = authorizationCode.issue(entropy);
  return { code: token, hashedCode: hash };
}

export function hashCliAuthorizationCode(code: string) {
  return authorizationCode.hash(code);
}

export function isCliAuthorizationCode(code: string) {
  return authorizationCode.is(code);
}

export function isCliAuthState(state: string) {
  return STATE_PATTERN.test(state);
}

export function issueCliAuthorizationRequestId(entropy: Uint8Array = randomBytes(32)) {
  if (entropy.byteLength !== 32) {
    throw new Error("CLI authorization requests require 32 bytes of entropy.");
  }
  return Buffer.from(entropy).toString("base64url");
}

export function isCliAuthorizationRequestId(id: string) {
  return AUTHORIZATION_REQUEST_PATTERN.test(id);
}

export function parseLoopbackRedirectUri(input: string) {
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    return null;
  }
  if (
    url.protocol !== "http:" ||
    url.hostname !== "127.0.0.1" ||
    !url.port ||
    url.username ||
    url.password ||
    url.pathname !== "/callback" ||
    url.search ||
    url.hash
  ) {
    return null;
  }
  const port = Number(url.port);
  if (!Number.isSafeInteger(port) || port < 1024 || port > 65_535) {
    return null;
  }
  return url.toString();
}

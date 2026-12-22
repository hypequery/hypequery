import { createHash, randomBytes } from "node:crypto";

import { defineBearerToken } from "@/lib/secrets/bearer-token";
import { USER_CODE_ALPHABET, USER_CODE_LENGTH } from "./user-code";

export { formatUserCode, normalizeUserCode } from "./user-code";

/**
 * Device-authorization sign-in (RFC 8628). The CLI keeps the device
 * code, a 256-bit bearer secret it polls with. The person approving types or
 * follows the user code: eight letters from a 20-consonant alphabet with no
 * vowels or look-alikes (RFC 8628 §6.1), about 34.6 bits, shown as
 * `BCDF-GHJK`. Only domain-separated digests of either code are stored.
 */

const deviceCode = defineBearerToken({
  marker: "hqdc_v1_",
  hashDomain: "hypequery:cli-device-code:v1\0",
  name: "Device code",
});
const USER_CODE_HASH_DOMAIN = "hypequery:cli-device-user-code:v1\0";

/** How long the person has to approve: enough for a magic-link sign-up. */
export const DEVICE_AUTHORIZATION_TTL_MS = 10 * 60 * 1_000;
/** The polling interval the CLI starts with (RFC 8628 §3.2 default). */
export const DEVICE_POLL_INTERVAL_SECONDS = 5;
/** `slow_down` adds this much to the interval (RFC 8628 §3.5). */
export const DEVICE_SLOW_DOWN_STEP_SECONDS = 5;
export const DEVICE_MAX_POLL_INTERVAL_SECONDS = 60;
export const DEVICE_CODE_GRANT_TYPE = "urn:ietf:params:oauth:grant-type:device_code";

export function issueDeviceCode(entropy?: Uint8Array) {
  const { token, hash } = deviceCode.issue(entropy);
  return { code: token, hashedCode: hash };
}

export function isDeviceCode(code: string) {
  return deviceCode.is(code);
}

export function hashDeviceCode(code: string) {
  return deviceCode.hash(code);
}

/**
 * A uniformly random user code. Bytes at or above 240 are rejected so each
 * letter is equally likely (240 is the largest multiple of 20 under 256).
 */
export function issueUserCode(random: (size: number) => Uint8Array = randomBytes) {
  let code = "";
  while (code.length < USER_CODE_LENGTH) {
    for (const byte of random(USER_CODE_LENGTH * 2)) {
      if (byte >= 240) continue;
      code += USER_CODE_ALPHABET[byte % USER_CODE_ALPHABET.length];
      if (code.length === USER_CODE_LENGTH) break;
    }
  }
  return code;
}

export function hashUserCode(code: string) {
  return createHash("sha256").update(USER_CODE_HASH_DOMAIN).update(code).digest("hex");
}

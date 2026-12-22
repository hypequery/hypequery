import { CAPABILITIES, can, type Capability } from "@/lib/organizations/capabilities";
import { defineBearerToken } from "@/lib/secrets/bearer-token";

/**
 * Management tokens (`hqmt_v1_`), decision 0019 §3. A token is a
 * bearer secret bound to one user in one organisation. Only a
 * domain-separated SHA-256 digest is stored, so a database read can't be
 * replayed as a token.
 */

export const MANAGEMENT_TOKEN_MARKER = "hqmt_v1_";
const managementToken = defineBearerToken({
  marker: MANAGEMENT_TOKEN_MARKER,
  hashDomain: "hypequery:management-token:v1\0",
  name: "Management token",
});

/** CLI sign-in tokens last 30 days; the CLI signs in again after that. */
export const MANAGEMENT_TOKEN_TTL_MS = 30 * 24 * 60 * 60 * 1_000;

export type IssuedManagementToken = {
  readonly token: string;
  readonly hashedToken: string;
  readonly tokenPrefix: string;
};

/** True for anything shaped like a management token, so callers never send it elsewhere. */
export function looksLikeManagementToken(token: string): boolean {
  return token.startsWith("hqmt_");
}

export function isManagementToken(token: string): boolean {
  return managementToken.is(token);
}

export function hashManagementToken(token: string): string {
  return managementToken.hash(token);
}

export function issueManagementToken(entropy?: Uint8Array): IssuedManagementToken {
  const { token, hash, displayPrefix } = managementToken.issue(entropy);
  return { token, hashedToken: hash, tokenPrefix: displayPrefix };
}

function isCapability(value: string): value is Capability {
  return (CAPABILITIES as readonly string[]).includes(value);
}

/**
 * A requested cap, checked against the issuing user's role: every entry must
 * be a capability the role holds. Null keeps the role's own (no cap). Throws
 * on anything else, so a token is never issued above its holder.
 */
export function capabilityCapFor(
  role: string,
  requested: readonly string[] | null | undefined,
): Capability[] | null {
  if (requested == null) return null;
  const cap: Capability[] = [];
  for (const name of new Set(requested)) {
    if (!isCapability(name)) throw new Error(`Unknown capability "${name}".`);
    if (!can(role, name)) throw new Error(`Your role doesn't have "${name}".`);
    cap.push(name);
  }
  return CAPABILITIES.filter((name) => cap.includes(name));
}

/**
 * What a token may do now: its user's live role, narrowed by its cap. A
 * demotion takes effect on the next call because `role` is read per call.
 */
export function effectiveCapabilities(
  role: string,
  cap: readonly string[] | null | undefined,
): Capability[] {
  return CAPABILITIES.filter((name) => can(role, name) && (cap == null || cap.includes(name)));
}

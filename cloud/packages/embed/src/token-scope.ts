/** Claims that change on every mint without changing what the token allows. */
const PER_MINT_CLAIMS = new Set(["exp", "iat", "nbf", "jti"]);

/** `value` with object keys sorted at every level, so equal claims serialise equally. */
function sorted(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sorted);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((key) => [key, sorted((value as Record<string, unknown>)[key])]),
    );
  }
  return value;
}

/**
 * What a token lets its holder see, as a string to compare: a JWT's claims
 * without the ones that change on every mint (who, tenant, permission set,
 * attributes), or the token itself when it can't be read. Not verified, and
 * not a security check: it only decides whether results fetched with the last
 * token may still be shown. A refreshed JWT with the same claims keeps them;
 * anything else drops them.
 */
export function tokenScope(token: string): string {
  const parts = token.split(".");
  if (parts.length !== 3) return token;
  try {
    const base64 = parts[1]!.replace(/-/g, "+").replace(/_/g, "/");
    const claims: unknown = JSON.parse(
      atob(base64.padEnd(base64.length + ((4 - (base64.length % 4)) % 4), "=")),
    );
    if (!claims || typeof claims !== "object" || Array.isArray(claims)) return token;
    const kept = Object.fromEntries(
      Object.entries(claims).filter(([name]) => !PER_MINT_CLAIMS.has(name)),
    );
    return `jwt:${JSON.stringify(sorted(kept))}`;
  } catch {
    return token;
  }
}

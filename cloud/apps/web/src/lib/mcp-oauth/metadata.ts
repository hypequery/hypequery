/** The issuer: this deployment's canonical origin, never the Host header. */
export function oauthIssuer(canonicalOrigin = process.env.BETTER_AUTH_URL): string | undefined {
  if (!canonicalOrigin) return undefined;
  try {
    return new URL(canonicalOrigin).origin;
  } catch {
    return undefined;
  }
}

/** Where Better Auth is mounted; its authorization server's issuer ends with it. */
export const OAUTH_AUTHORIZATION_SERVER_PATH = "/api/auth";

/**
 * The issuer identifier of the app's authorization server (Better Auth's): the
 * `issuer` in its RFC 8414 metadata and the `iss` on its redirects. That is
 * Better Auth's base URL, the canonical origin plus its mount path, not the
 * bare origin `oauthIssuer` returns.
 */
export function oauthAuthorizationServerIssuer(
  canonicalOrigin = process.env.BETTER_AUTH_URL,
): string | undefined {
  const origin = oauthIssuer(canonicalOrigin);
  return origin === undefined ? undefined : `${origin}${OAUTH_AUTHORIZATION_SERVER_PATH}`;
}

/**
 * CORS for the endpoints a browser-based MCP client calls directly. They carry
 * no cookies and authorize nothing by origin, so any origin may call them.
 */
export const OAUTH_CORS_HEADERS = Object.freeze({
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, MCP-Protocol-Version",
  "Access-Control-Max-Age": "600",
});

import { LOWERCASE_UUID } from "@/lib/id-patterns";
import { OAUTH_CORS_HEADERS, oauthAuthorizationServerIssuer } from "@/lib/mcp-oauth/metadata";

/**
 * Small HTTP pieces of the tenant authorization server: the
 * browser-binding cookie, and OAuth's JSON error and success shapes.
 */

const COOKIE_PREFIX = "__Host-hqmcb_";

export function isSignInRequestId(value: string | null): value is string {
  return value !== null && LOWERCASE_UUID.test(value);
}

/**
 * One cookie per sign-in, so two sign-ins in one browser don't collide.
 * `__Host-`: this exact origin only, https, never sent to another customer's
 * subdomain. Lax, so it comes back on the provider's top-level redirect.
 */
export function browserBindingCookie(requestId: string, token: string, maxAgeSeconds: number) {
  return `${COOKIE_PREFIX}${requestId}=${token}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSeconds}`;
}

export function clearBrowserBindingCookie(requestId: string) {
  return `${COOKIE_PREFIX}${requestId}=; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=0`;
}

export function readBrowserBinding(request: Request, requestId: string): string | null {
  const name = `${COOKIE_PREFIX}${requestId}`;
  for (const part of (request.headers.get("cookie") ?? "").split(";")) {
    const [key, ...rest] = part.trim().split("=");
    if (key === name) return rest.join("=") || null;
  }
  return null;
}

/**
 * Whether a form post came from a page on this origin: the browser's own
 * `Origin`, or `Sec-Fetch-Site` when a privacy setting withholds it.
 */
export function isSameOriginPost(request: Request, origin: string): boolean {
  const sent = request.headers.get("origin");
  if (sent !== null && sent !== "null") return sent === origin;
  return request.headers.get("sec-fetch-site") === "same-origin";
}

/**
 * The `iss` a client is told on the redirect back (RFC 9207): the issuer of the
 * authorization server it started at, exactly as that server's metadata names
 * it, or a client that checks `iss` refuses the code. A sign-in started from
 * the hypequery app answers as the app's server (Better Auth's, whose
 * issuer carries its `/api/auth` path); any other as the customer origin.
 */
export function tenantResponseIssuer(
  audience: "customer_origin" | "app",
  customerOrigin: string,
): string {
  return audience === "app" ? (oauthAuthorizationServerIssuer() ?? customerOrigin) : customerOrigin;
}

const NO_STORE = { "Cache-Control": "no-store", Pragma: "no-cache" };

/** A JSON answer for an endpoint MCP clients call directly; any origin may read it. */
export function oauthJson(body: unknown, status = 200, headers: Record<string, string> = {}) {
  return Response.json(body, {
    status,
    headers: { ...OAUTH_CORS_HEADERS, ...NO_STORE, ...headers },
  });
}

export type OAuthErrorCode =
  | "invalid_request"
  | "invalid_client"
  | "invalid_grant"
  | "unauthorized_client"
  | "unsupported_grant_type"
  | "invalid_target"
  | "invalid_client_metadata"
  | "invalid_redirect_uri"
  | "temporarily_unavailable"
  | "server_error";

/** RFC 6749 §5.2 error, with the status each one conventionally carries. */
export function oauthError(error: OAuthErrorCode, description: string) {
  const status =
    error === "invalid_client"
      ? 401
      : error === "temporarily_unavailable"
        ? 503
        : error === "server_error"
          ? 500
          : 400;
  return oauthJson(
    { error, error_description: description },
    status,
    error === "invalid_client" ? { "WWW-Authenticate": 'Basic realm="hypequery"' } : {},
  );
}

/** A redirect the browser follows with GET, whatever method brought it here. */
export function seeOther(location: string, headers: Record<string, string> = {}) {
  return new Response(null, {
    status: 303,
    headers: { Location: location, ...NO_STORE, ...headers },
  });
}

/** A CSP source matching where a redirect URI points, for `form-action`. */
export function cspSourceFor(url: string): string | null {
  try {
    const parsed = new URL(url);
    if (parsed.protocol === "https:" || parsed.protocol === "http:") return parsed.origin;
    return /^[a-z][a-z0-9+.-]*:$/.test(parsed.protocol) ? parsed.protocol : null;
  } catch {
    return null;
  }
}

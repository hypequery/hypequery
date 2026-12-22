/**
 * Better Auth's token introspection (RFC 7662), called in-process.
 *
 * The app introspects on every MCP request: the member connector, each project's
 * MCP endpoint, and a customer app's client check. These used to go through
 * `auth.handler` with a synthetic request, which runs Better Auth's HTTP rate
 * limiter. The OAuth provider limits `/oauth2/introspect` to 100 calls a
 * minute, and a synthetic request carries no client address, so every caller
 * shared one bucket: one agent's burst of parallel queries spent it, each
 * later call was refused as an invalid token, and clients signed out
 * (2026-12-03). The limiter guards the endpoint from the outside; the app's own
 * calls follow requests that are already authenticated and limited.
 *
 * `auth.api` runs the same endpoint without the router, so without the
 * limiter. `asResponse` keeps the HTTP answer (a 400 `invalid_client` stays a
 * 400), so callers read it as before.
 *
 * The provider reads `client_secret_basic` credentials from the request's
 * `Authorization` header, not from `headers`, so the call carries a request
 * with the same headers and body. Without it a Basic client is always
 * `invalid_client`.
 */
export async function introspectInProcess(
  body: Readonly<Record<string, string>>,
  headers: Readonly<Record<string, string>> = {},
): Promise<Response> {
  const { auth } = await import("@/auth");
  const requestHeaders = new Headers({
    "content-type": "application/x-www-form-urlencoded",
    ...headers,
  });
  return auth.api.oauth2Introspect({
    body: { ...body } as { token: string },
    headers: requestHeaders,
    request: new Request(`${auth.options.baseURL}/api/auth/oauth2/introspect`, {
      method: "POST",
      headers: requestHeaders,
      body: new URLSearchParams(body),
    }),
    asResponse: true,
  });
}

/**
 * The app could not tell whether a token is valid: introspection failed for a
 * reason that isn't the token's (the provider or its database is down, or it
 * refused the app's own resource client). Answered as 503, so a client retries
 * with the token it holds rather than discarding it and signing in again.
 */
export class TokenVerificationUnavailableError extends Error {
  constructor(readonly status: number | null) {
    super("Token verification is unavailable.");
    this.name = "TokenVerificationUnavailableError";
  }
}

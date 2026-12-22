/**
 * Resuming an OAuth authorization after sign-in.
 *
 * Better Auth's OAuth provider sends a signed-out client to `/login` with the
 * signed authorization query (`?response_type=code&client_id=…&sig=…`). Its own
 * resume only works when the session cookie is set in the same request as the
 * sign-in call, which a magic link never is: the cookie is set later, when the
 * link is opened, so the request was lost and sign-in landed on the home page.
 *
 * The query can't ride in the magic link's `callbackURL` either: Better Auth
 * decodes that twice and rejects the `:` in an encoded `client_id` URL. So
 * middleware keeps the query in a short-lived httpOnly cookie when `/login`
 * opens with one, sign-in lands on {@link OAUTH_RESUME_PATH}, and that route
 * verifies the signature and re-enters the authorize endpoint.
 */

export const OAUTH_RESUME_COOKIE = "hq_oauth_resume";
/** Matches the provider's default signed-query lifetime (`codeExpiresIn`). */
export const OAUTH_RESUME_COOKIE_MAX_AGE = 600;
/** Browsers drop cookies over ~4 KB; a larger (URL-encoded) value is not kept. */
export const OAUTH_RESUME_MAX_QUERY_LENGTH = 3_500;
export const OAUTH_RESUME_PATH = "/oauth/resume";
export const OAUTH_AUTHORIZE_PATH = "/api/auth/oauth2/authorize";

/** Whether a page's query is the provider's signed authorization request. */
export function isSignedOAuthQuery(params: URLSearchParams): boolean {
  return (
    params.getAll("sig").length === 1 &&
    params.has("exp") &&
    params.has("client_id") &&
    params.get("response_type") === "code"
  );
}

/** The prompts a fresh sign-in satisfies; the provider drops them after one. */
const SIGN_IN_PROMPTS = new Set(["login", "create"]);

/**
 * Whether the client asked for a sign-in an existing session can't satisfy
 * (`prompt=login` or `create`, or a `max_age` the session exceeded): the login
 * page then asks for a fresh sign-in rather than offering to continue, which
 * would only send the browser straight back to it.
 */
export function requiresFreshSignIn(params: URLSearchParams): boolean {
  const prompts = params.get("prompt")?.split(" ") ?? [];
  return params.has("max_age") || prompts.some((p) => SIGN_IN_PROMPTS.has(p));
}

/** When the provider signed the query (`ba_iat`, milliseconds), if it says. */
export function signedQueryIssuedAt(query: string): number | null {
  const issuedAt = Number(new URLSearchParams(query).get("ba_iat"));
  return Number.isFinite(issuedAt) && issuedAt > 0 ? issuedAt : null;
}

/**
 * The authorize URL for a verified signed query: the client's original
 * parameters, without the signature fields the provider added. When the
 * session was created after the query was signed (`signedInSince`), that
 * sign-in satisfies `prompt=login`/`create` and `max_age`, so they go too, as
 * in the provider's own after-sign-in resume; an older session keeps them, and
 * authorize asks for a sign-in again.
 */
export function authorizeUrlFromSignedQuery(query: string, signedInSince: boolean): string {
  const params = new URLSearchParams(query);
  for (const key of [...new Set(params.keys())]) {
    if (key === "sig" || key === "exp" || key.startsWith("ba_")) params.delete(key);
  }
  if (signedInSince) {
    params.delete("max_age");
    const prompts =
      params
        .get("prompt")
        ?.split(" ")
        .filter((p) => p && !SIGN_IN_PROMPTS.has(p)) ?? [];
    if (prompts.length) params.set("prompt", prompts.join(" "));
    else params.delete("prompt");
  }
  return `${OAUTH_AUTHORIZE_PATH}?${params.toString()}`;
}

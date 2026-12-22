import { isConnectorResource } from "@/lib/connector/oauth";
import { oauthIssuer } from "@/lib/mcp-oauth/metadata";

/** Where someone who isn't signed in chooses: a hypequery team, or a company's customer. */
export const CONNECT_CHOICE_PAGE = "/oauth/connect";

/**
 * Better Auth sends an unauthenticated authorization request for the app's
 * `/mcp` to the login page. Customers of companies on hypequery connect there
 * too, without an app account, so they are asked which they are first; a
 * team member continues to the same login page from there. Requests for any
 * other resource, and every other response, are left as they are.
 */
export function toConnectChoice(response: Response, resource: string | null): Response {
  const issuer = oauthIssuer();
  const location = response.headers.get("location");
  if (!issuer || !location || !isConnectorResource(resource, issuer)) return response;
  const target = new URL(location, issuer);
  if (target.origin !== issuer || target.pathname !== "/login") return response;
  const headers = new Headers(response.headers);
  headers.set("location", `${CONNECT_CHOICE_PAGE}${target.search}`);
  return new Response(response.body, { status: response.status, headers });
}

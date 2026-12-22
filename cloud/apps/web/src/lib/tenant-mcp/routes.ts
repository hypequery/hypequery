import type { ProtocolDeploymentReleaseTarget } from "@hypequery/protocol";
import { readBoundedBody } from "@/lib/http/bounded-body";
import { CUSTOMER_OAUTH_METADATA_PATH, CUSTOMER_OAUTH_PATHS } from "@/lib/endpoints/customer-paths";
import { OAUTH_CORS_HEADERS } from "@/lib/mcp-oauth/metadata";
import {
  handleTenantAppHandoff,
  handleTenantAuthorize,
  handleTenantCallback,
  handleTenantConfirm,
  type TenantOAuthContext,
} from "./authorize-handlers";
import { tenantMcpRegistrationSchema } from "./client-registration";
import { TenantMcpClientLimitError, registerTenantMcpClient } from "./client-store";
import { oauthError, oauthJson } from "./http";
import { tenantAuthorizationServerMetadata } from "./metadata";
import { readTenantSignIn } from "./oidc-client-store";
import { handleTenantRevoke, handleTenantToken } from "./token-handlers";

const MAX_REGISTRATION_BYTES = 16 * 1024;

function notFound() {
  return Response.json(
    { error: { code: "HQ_CLOUD_GATEWAY_NOT_FOUND", message: "Customer endpoint not found." } },
    { status: 404, headers: { "Cache-Control": "no-store" } },
  );
}

/** POST /oauth/register (RFC 7591). Open by design; bounded per project. */
async function handleRegister(request: Request, context: TenantOAuthContext) {
  let body: unknown;
  try {
    body = JSON.parse(await readBoundedBody(request, MAX_REGISTRATION_BYTES));
  } catch {
    return oauthError("invalid_client_metadata", "Send the client metadata as JSON.");
  }
  const parsed = tenantMcpRegistrationSchema.safeParse(body);
  if (!parsed.success) {
    const redirects = parsed.error.issues.some((issue) => issue.path[0] === "redirect_uris");
    return redirects
      ? oauthError(
          "invalid_redirect_uri",
          "Redirect URIs must be https, http on a loopback address, or an app's own scheme, without fragments.",
        )
      : oauthError(
          "invalid_client_metadata",
          "Only the authorization_code and refresh_token grants, with code responses, are supported.",
        );
  }
  try {
    return oauthJson(await registerTenantMcpClient(context.signIn.projectId, parsed.data), 201);
  } catch (error) {
    if (error instanceof TenantMcpClientLimitError) {
      return oauthError("temporarily_unavailable", "Too many clients are registered here.");
    }
    throw error;
  }
}

/** Whether the customer origin serves this path as its tenant authorization server. */
export type TenantOAuthRoute =
  "metadata" | "register" | "authorize" | "handoff" | "confirm" | "callback" | "token" | "revoke";

export function tenantOAuthRoute(pathname: string): TenantOAuthRoute | null {
  if (pathname === CUSTOMER_OAUTH_METADATA_PATH) return "metadata";
  for (const [route, path] of Object.entries(CUSTOMER_OAUTH_PATHS)) {
    if (pathname === path) return route as TenantOAuthRoute;
  }
  return null;
}

/**
 * The tenant authorization server on a customer origin. It exists
 * only while the project has OIDC sign-in configured; otherwise every
 * path answers as if it weren't there. It is separate from Better Auth's
 * provider, so a tenant's user never becomes an app user.
 */
export async function handleTenantOAuthRequest(
  request: Request,
  input: {
    readonly pathname: string;
    readonly origin: string;
    readonly target: ProtocolDeploymentReleaseTarget;
  },
): Promise<Response> {
  const route = tenantOAuthRoute(input.pathname);
  if (!route) return notFound();
  const browserFacing =
    route === "authorize" || route === "handoff" || route === "confirm" || route === "callback";
  if (request.method === "OPTIONS" && !browserFacing) {
    return new Response(null, { status: 204, headers: OAUTH_CORS_HEADERS });
  }
  const signIn = await readTenantSignIn(input.target);
  if (!signIn) return notFound();
  const context: TenantOAuthContext = { origin: input.origin, target: input.target, signIn };
  const method = request.method;
  switch (route) {
    case "metadata":
      return method === "GET"
        ? oauthJson(tenantAuthorizationServerMetadata(input.origin))
        : notFound();
    case "register":
      return method === "POST" ? handleRegister(request, context) : notFound();
    case "authorize":
      return method === "GET" ? handleTenantAuthorize(request, context) : notFound();
    case "handoff":
      return method === "GET" ? handleTenantAppHandoff(request, context) : notFound();
    case "confirm":
      return method === "POST" ? handleTenantConfirm(request, context) : notFound();
    case "callback":
      return method === "GET" ? handleTenantCallback(request, context) : notFound();
    case "token":
      return method === "POST" ? handleTenantToken(request, context) : notFound();
    case "revoke":
      return method === "POST" ? handleTenantRevoke(request, context) : notFound();
  }
}

import { auth } from "@/auth";
import { toNextJsHandler } from "better-auth/next-js";
import { ensureOAuthResource } from "@/lib/connector/oauth";
import { toConnectChoice } from "@/lib/customer-app/connect-choice";
import {
  handleAppCustomerRevoke,
  handleAppCustomerToken,
  isCustomerRevocation,
  isCustomerTokenRequest,
  readCustomerTokenForm,
} from "@/lib/customer-app/token";
import { OAUTH_CORS_HEADERS } from "@/lib/mcp-oauth/metadata";
import { releaseRefreshTokensFromExpiredSessions } from "@/lib/mcp-oauth/offline-access";
import { withAuditRequestActor } from "@/lib/audit/actor";
import { withClientAddress } from "@/lib/http/client-address";

const betterAuth = toNextJsHandler(auth);
// Every request reaches Better Auth with the trusted client address stamped,
// so its rate limits key per client, not one shared bucket (auth.ts).
const handler = {
  GET: (request: Request) => betterAuth.GET(withClientAddress(request)),
  POST: (request: Request) => betterAuth.POST(withClientAddress(request)),
};
const publicOAuthPath = (pathname: string) =>
  pathname === "/api/auth/oauth2/token" ||
  pathname === "/api/auth/oauth2/register" ||
  pathname.includes("/.well-known/oauth-authorization-server");

function withPublicCors(response: Response, pathname: string) {
  if (!publicOAuthPath(pathname)) return response;
  const result = new Response(response.body, response);
  for (const [key, value] of Object.entries(OAUTH_CORS_HEADERS)) result.headers.set(key, value);
  return result;
}

export async function GET(request: Request) {
  const url = new URL(request.url);
  if (url.pathname === "/api/auth/oauth2/authorize") {
    const resource = url.searchParams.get("resource");
    if (resource && !(await ensureOAuthResource(resource))) {
      return Response.json({ error: "invalid_target" }, { status: 400 });
    }
    return toConnectChoice(await handler.GET(request), resource);
  }
  return withPublicCors(await handler.GET(request), url.pathname);
}

export async function POST(request: Request) {
  const url = new URL(request.url);
  // A customer's sign-in through the app issues tenant sign-in
  // secrets, which Better Auth never does: their prefix routes them.
  if (url.pathname === "/api/auth/oauth2/token" || url.pathname === "/api/auth/oauth2/revoke") {
    const form = await readCustomerTokenForm(request);
    if (form && url.pathname.endsWith("/token") && isCustomerTokenRequest(form)) {
      return handleAppCustomerToken(request, form);
    }
    if (form && url.pathname.endsWith("/revoke") && isCustomerRevocation(form)) {
      return handleAppCustomerRevoke(request, form);
    }
    // A connection outlives the browser session that approved it: release this
    // client's refresh tokens from any expired session before Better Auth
    // issues an access token that would name one.
    const clientId = form?.get("client_id");
    if (
      clientId &&
      url.pathname.endsWith("/token") &&
      form?.get("grant_type") === "refresh_token"
    ) {
      await releaseRefreshTokensFromExpiredSessions(clientId).catch((error: unknown) => {
        // The refresh still runs; at worst it behaves as it did before.
        console.warn("Could not release refresh tokens from expired sessions.", {
          code: "HQ_CLOUD_OFFLINE_ACCESS_RELEASE_FAILED",
          ...(error instanceof Error ? { name: error.name, message: error.message } : {}),
        });
      });
    }
  }
  if (url.pathname === "/api/auth/oauth2/register") {
    const body = await request
      .clone()
      .json()
      .catch(() => null);
    if (body && typeof body === "object" && !Array.isArray(body)) {
      const registration = { ...body } as Record<string, unknown>;
      if ("resources" in registration) {
        const resources = registration.resources;
        if (
          !Array.isArray(resources) ||
          resources.length > 4 ||
          !resources.every((resource) => typeof resource === "string")
        ) {
          return Response.json(
            { error: "invalid_target" },
            { status: 400, headers: OAUTH_CORS_HEADERS },
          );
        }
        for (const resource of resources) {
          if (!(await ensureOAuthResource(resource))) {
            return Response.json(
              { error: "invalid_target" },
              { status: 400, headers: OAUTH_CORS_HEADERS },
            );
          }
        }
        // Better Auth's registration allowlist is static; the app's targets are
        // dynamic. Its consent and live grant enforce resource access instead.
        delete registration.resources;
      }
      if (
        registration.application_type === undefined &&
        Array.isArray(registration.redirect_uris)
      ) {
        const nativeRedirect = registration.redirect_uris.some((value) => {
          if (typeof value !== "string") return false;
          try {
            const uri = new URL(value);
            return (
              !["http:", "https:"].includes(uri.protocol) ||
              (uri.protocol === "http:" &&
                ["localhost", "127.0.0.1", "[::1]"].includes(uri.hostname))
            );
          } catch {
            return false;
          }
        });
        if (nativeRedirect) registration.application_type = "native";
      }
      request = new Request(request, { body: JSON.stringify(registration) });
    }
  }
  if (url.pathname.startsWith("/api/auth/organization/")) {
    // Better Auth's member hooks don't say who acted; the audit log needs it.
    const session = await auth.api.getSession({ headers: request.headers }).catch(() => null);
    return withAuditRequestActor(session?.user.id, () => handler.POST(request));
  }
  return withPublicCors(await handler.POST(request), url.pathname);
}

export function OPTIONS(request: Request) {
  const pathname = new URL(request.url).pathname;
  return new Response(null, {
    status: 204,
    headers: publicOAuthPath(pathname) ? OAUTH_CORS_HEADERS : {},
  });
}

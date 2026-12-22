import { endpointSlugFromHost, customerEndpointOrigin } from "@/lib/endpoints/customer-host";
import { targetForEndpointSlug } from "@/lib/endpoints/customer-target";
import {
  CUSTOMER_EMBED_CATALOG_PATH,
  CUSTOMER_EMBED_QUERY_PATH,
  CUSTOMER_EMBED_SCRIPT_PATH,
  CUSTOMER_EMBED_TILE_QUERY_PATH,
  CUSTOMER_EMBED_TENANTS_PATH,
  CUSTOMER_EMBED_USAGE_PATH,
  CUSTOMER_EMBED_TOKENS_PATH,
  CUSTOMER_JWKS_PATH,
  CUSTOMER_MCP_PATH,
  CUSTOMER_MCP_METADATA_PATH,
  embedDashboardTileQueryPath,
  isCustomerOAuthPath,
  isEmbedDashboardsPath,
  isEmbedThreadsPath,
} from "@/lib/endpoints/customer-paths";
import { withEmbedOriginPolicy } from "@/lib/embed-settings/browser-access";
import { isEndUserRequest } from "@/lib/end-user-auth/request";
import { buildProtectedResourceMetadata } from "@/lib/endpoints/protected-resource";
import { OAUTH_CORS_HEADERS, oauthIssuer } from "@/lib/mcp-oauth/metadata";
import { readActiveDeploymentContract } from "@/lib/control-plane/active-contract";
import { liveGatewayTarget } from "@/lib/endpoints/route-target";
import { handleExecuteRequest } from "@/lib/gateway/execute-handler";
import {
  handleMcpDelete,
  handleMcpGet,
  handleMcpOptions,
  handleMcpPost,
} from "@/lib/mcp/route-handler";
import { handleEmbedTokenRequest } from "@/lib/embed-tokens/mint-handler";
import { handleEmbedTenantSyncRequest } from "@/lib/customer-access/tenant-sync-handler";
import { handleAnalysesRequest } from "@/lib/analyses/handler";
import { handleThreadsRequest } from "@/lib/embed-chat/handler";
import { handleEmbedQueryRequest } from "@/lib/embed-chat/query-handler";
import { handleEmbedTileRequest } from "@/lib/embed-chat/tile-handler";
import { handleEmbedCatalogRequest } from "@/lib/embed-chat/catalog-handler";
import { handleEmbedUsageRequest } from "@/lib/embed-chat/usage-handler";
import { handleEmbedScriptRequest } from "./embed-script";

/**
 * The customer origin's dispatcher (`{slug}.hypequery.app`, served by
 * app/api/customer-gateway): finds the project from the host and hands each
 * path to the same handler the project's /api/gateway route uses.
 */

type Context = { params: Promise<{ path?: string[] }> };
const NO_STORE = { "Cache-Control": "no-store" };

function notFound() {
  return Response.json(
    { error: { code: "HQ_CLOUD_GATEWAY_NOT_FOUND", message: "Customer endpoint not found." } },
    { status: 404, headers: NO_STORE },
  );
}

function publicRequest(request: Request, origin: string, pathname: string) {
  const rewritten = new URL(request.url);
  const headers = new Headers(request.headers);
  // App sessions are never authentication on the separate customer domain.
  headers.delete("cookie");
  return new Request(`${origin}${pathname}${rewritten.search}`, {
    method: request.method,
    headers,
    body: request.body,
    signal: request.signal,
    ...(request.body ? { duplex: "half" as const } : {}),
  } as RequestInit & { duplex?: "half" });
}

export async function dispatchCustomerGatewayRequest(request: Request, context: Context) {
  const slug = endpointSlugFromHost(request.headers.get("host"));
  if (!slug) return notFound();
  const target = await targetForEndpointSlug(slug);
  if (!target) return notFound();

  const parts = (await context.params).path ?? [];
  const pathname = `/${parts.join("/")}`;
  const origin = customerEndpointOrigin(slug);
  if (pathname === CUSTOMER_MCP_METADATA_PATH) {
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: OAUTH_CORS_HEADERS });
    }
    if (request.method !== "GET") return notFound();
    // With OIDC sign-in configured, this is the tenants' URL: their users sign
    // in through the customer's provider here. The app's members use the
    // app-origin gateway URL, whose metadata names the app's own server.
    const signIn = await (
      await import("@/lib/tenant-mcp/oidc-client-store")
    ).readTenantSignIn(target);
    const issuer = signIn ? origin : oauthIssuer();
    return Response.json(
      buildProtectedResourceMetadata(
        `${origin}${CUSTOMER_MCP_PATH}`,
        undefined,
        issuer === undefined ? undefined : issuer === origin ? origin : `${issuer}/api/auth`,
      ),
      { headers: { ...OAUTH_CORS_HEADERS, ...NO_STORE } },
    );
  }
  // The `<script>` build of mountEmbed, for pages with no build step.
  if (pathname === CUSTOMER_EMBED_SCRIPT_PATH) return handleEmbedScriptRequest(request);
  // The project's active signing keys, for the customer's own services.
  if (pathname === CUSTOMER_JWKS_PATH) {
    const { handleSigningKeysJwksRequest } = await import("@/lib/signing-keys/jwks");
    return handleSigningKeysJwksRequest(request, target);
  }
  // The tenant authorization server reads its own cookie, so it gets the
  // request as sent rather than the cookie-less copy below.
  if (isCustomerOAuthPath(pathname)) {
    const { handleTenantOAuthRequest } = await import("@/lib/tenant-mcp/routes");
    return handleTenantOAuthRequest(request, { pathname, origin, target });
  }

  const forwarded = publicRequest(request, origin, pathname);
  // The gateway routes are addressed by the project's protocol name alone.
  const project = target.project;
  const live = { target: liveGatewayTarget(project), readSnapshot: readActiveDeploymentContract };
  if (pathname === CUSTOMER_EMBED_TOKENS_PATH) {
    return request.method === "POST"
      ? handleEmbedTokenRequest(forwarded, liveGatewayTarget(project))
      : notFound();
  }
  // End users' browsers call these from the customer's pages.
  if (pathname === CUSTOMER_EMBED_QUERY_PATH) {
    return withEmbedOriginPolicy(request, slug, async () =>
      request.method === "POST"
        ? handleEmbedQueryRequest(forwarded, liveGatewayTarget(project))
        : notFound(),
    );
  }
  // Dashboard tiles run on the server, as the app's dashboards run them.
  if (pathname === CUSTOMER_EMBED_TILE_QUERY_PATH) {
    return withEmbedOriginPolicy(request, slug, async () =>
      request.method === "POST"
        ? handleEmbedTileRequest(forwarded, liveGatewayTarget(project), { kind: "draft" })
        : notFound(),
    );
  }
  const savedTile = embedDashboardTileQueryPath(pathname);
  if (savedTile) {
    return withEmbedOriginPolicy(request, slug, async () =>
      request.method === "POST"
        ? handleEmbedTileRequest(forwarded, liveGatewayTarget(project), {
            kind: "saved",
            dashboardId: savedTile.dashboardId,
            tileId: savedTile.tileId,
          })
        : notFound(),
    );
  }
  if (pathname === CUSTOMER_EMBED_USAGE_PATH) {
    return withEmbedOriginPolicy(request, slug, async () =>
      request.method === "GET"
        ? handleEmbedUsageRequest(forwarded, liveGatewayTarget(project))
        : notFound(),
    );
  }
  if (pathname === CUSTOMER_EMBED_CATALOG_PATH) {
    return withEmbedOriginPolicy(request, slug, async () =>
      request.method === "GET"
        ? handleEmbedCatalogRequest(forwarded, liveGatewayTarget(project))
        : notFound(),
    );
  }
  if (isEmbedThreadsPath(pathname)) {
    return withEmbedOriginPolicy(request, slug, async () => {
      switch (request.method) {
        case "GET":
        case "POST":
        case "DELETE":
          return handleThreadsRequest(forwarded, liveGatewayTarget(project), parts.slice(2));
        default:
          return notFound();
      }
    });
  }
  if (isEmbedDashboardsPath(pathname)) {
    return withEmbedOriginPolicy(request, slug, async () => {
      switch (request.method) {
        case "GET":
        case "POST":
        case "PUT":
        case "DELETE":
          return handleAnalysesRequest(forwarded, liveGatewayTarget(project), parts.slice(2));
        default:
          return notFound();
      }
    });
  }
  if (pathname === CUSTOMER_EMBED_TENANTS_PATH) {
    return request.method === "POST"
      ? handleEmbedTenantSyncRequest(forwarded, liveGatewayTarget(project))
      : notFound();
  }
  // Unknown embed protocol paths are not published dataset routes.
  if (pathname === "/embed" || pathname.startsWith("/embed/")) return notFound();
  if (pathname === CUSTOMER_MCP_PATH) {
    switch (request.method) {
      case "POST":
        return handleMcpPost(forwarded, live);
      case "GET":
        return handleMcpGet(forwarded, live);
      case "DELETE":
        return handleMcpDelete(forwarded, live);
      case "OPTIONS":
        return handleMcpOptions(forwarded, live);
      default:
        return notFound();
    }
  }

  const execute = async () => {
    switch (request.method) {
      case "POST":
      case "GET":
      case "PUT":
      case "PATCH":
      case "DELETE":
        return handleExecuteRequest(forwarded, parts, live);
      default:
        return notFound();
    }
  };
  // End users' browsers query datasets directly with their own token.
  // Only end-user tokens get CORS: a gateway key or session that ends up in a
  // page can't read results from it. A keyed request with an Origin still runs,
  // because server-side proxies and edge functions forward one; it just gets no
  // CORS, so a browser can't read the answer.
  if (request.method === "OPTIONS" || isEndUserRequest(request)) {
    return withEmbedOriginPolicy(request, slug, execute);
  }
  return execute();
}

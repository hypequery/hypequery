import { protectedResourceMetadataPath } from "@/lib/endpoints/protected-resource";

export const CUSTOMER_MCP_PATH = "/mcp";
export const CUSTOMER_MCP_METADATA_PATH = protectedResourceMetadataPath(CUSTOMER_MCP_PATH);
/** Where a customer's backend mints end-user embed tokens (decision 0015). */
export const CUSTOMER_EMBED_TOKENS_PATH = "/embed/tokens";
/** Where a customer's backend syncs its tenants for embedded chat. */
export const CUSTOMER_EMBED_TENANTS_PATH = "/embed/tenants";
/** End users' dashboards: this path and everything below it. */
export const CUSTOMER_EMBED_DASHBOARDS_PATH = "/embed/dashboards";
/** Runs one query by dataset name for an answer card or tile. */
export const CUSTOMER_EMBED_QUERY_PATH = "/embed/query";
/** Runs a draft dashboard tile on the server, shaped for its chart (as the members' route does). */
export const CUSTOMER_EMBED_TILE_QUERY_PATH = "/embed/tiles/query";
/** The datasets and fields an end user's answer controls may offer. */
export const CUSTOMER_EMBED_CATALOG_PATH = "/embed/catalog";
/** The end user's messages today against their limits. */
export const CUSTOMER_EMBED_USAGE_PATH = "/embed/usage";
/**
 * The tenant authorization server: its RFC 8414 metadata, and its
 * endpoints, which all live under one prefix.
 */
export const CUSTOMER_OAUTH_METADATA_PATH = "/.well-known/oauth-authorization-server";
export const CUSTOMER_OAUTH_PREFIX = "/oauth";
export const CUSTOMER_OAUTH_PATHS = Object.freeze({
  register: "/oauth/register",
  authorize: "/oauth/authorize",
  confirm: "/oauth/authorize/confirm",
  /** Where the hypequery app hands a customer's sign-in to this origin. */
  handoff: "/oauth/authorize/app",
  callback: "/oauth/callback",
  token: "/oauth/token",
  revoke: "/oauth/revoke",
});

export function isCustomerOAuthPath(pathname: string): boolean {
  return (
    pathname === CUSTOMER_OAUTH_METADATA_PATH ||
    pathname === CUSTOMER_OAUTH_PREFIX ||
    pathname.startsWith(`${CUSTOMER_OAUTH_PREFIX}/`)
  );
}

/**
 * The project's active managed signing keys as a JWKS document
 * (decision 0019 §15), for the customer's own services. Public: it lists
 * public keys only, and the gateway never reads it.
 */
export const CUSTOMER_JWKS_PATH = "/.well-known/jwks.json";

/**
 * The `<script>` build of `mountEmbed`, for a page with no build step.
 * Versioned by the bridge protocol it speaks (`BRIDGE_VERSION`); outside
 * `/embed`, which is the end-user API's.
 */
export const CUSTOMER_EMBED_SCRIPT_PATH = "/sdk/v2/embed.js";

/** End users' chat threads: this path and everything below it. */
export const CUSTOMER_EMBED_THREADS_PATH = "/embed/threads";

export function isEmbedThreadsPath(pathname: string): boolean {
  return (
    pathname === CUSTOMER_EMBED_THREADS_PATH ||
    pathname.startsWith(`${CUSTOMER_EMBED_THREADS_PATH}/`)
  );
}

/**
 * One saved dashboard tile run on the server.
 */
export function embedDashboardTileQueryPath(
  pathname: string,
): { readonly dashboardId: string; readonly tileId: string } | null {
  const match = /^\/embed\/dashboards\/([^/]+)\/tiles\/([^/]+)\/query$/.exec(pathname);
  return match ? { dashboardId: match[1]!, tileId: match[2]! } : null;
}

export function isEmbedDashboardsPath(pathname: string): boolean {
  return (
    pathname === CUSTOMER_EMBED_DASHBOARDS_PATH ||
    pathname.startsWith(`${CUSTOMER_EMBED_DASHBOARDS_PATH}/`)
  );
}

/** These paths belong to MCP or embedding rather than published REST datasets. */
export function isReservedCustomerPath(pathname: string): boolean {
  return (
    pathname === CUSTOMER_MCP_PATH ||
    pathname === CUSTOMER_MCP_METADATA_PATH ||
    pathname === CUSTOMER_EMBED_TOKENS_PATH ||
    pathname === CUSTOMER_EMBED_TENANTS_PATH ||
    pathname === CUSTOMER_JWKS_PATH ||
    isCustomerOAuthPath(pathname) ||
    // The customer-host router answers 404 for every `/embed` path it doesn't
    // know, so a dataset published under `/embed/…` is never reachable there.
    pathname === "/embed" ||
    pathname.startsWith("/embed/") ||
    isEmbedDashboardsPath(pathname) ||
    isEmbedThreadsPath(pathname) ||
    pathname === CUSTOMER_EMBED_QUERY_PATH ||
    pathname === CUSTOMER_EMBED_TILE_QUERY_PATH ||
    pathname === CUSTOMER_EMBED_CATALOG_PATH ||
    pathname === CUSTOMER_EMBED_USAGE_PATH
  );
}

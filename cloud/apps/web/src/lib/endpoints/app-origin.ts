import { oauthIssuer } from "@/lib/mcp-oauth/metadata";

/**
 * Where the hypequery app's connector is served (decision 0019 §14).
 *
 * The connector is `/mcp` on the app origin (`BETTER_AUTH_URL`). Once
 * `HYPEQUERY_APP_MCP_ORIGIN` is set (`https://mcp.example.com`, say), it is also
 * `/mcp` on that origin, which becomes its canonical URL: the one the
 * directory lists and new connections use. The app origin's `/mcp` keeps
 * working for connections made before the switch.
 *
 * Each origin is its own OAuth resource identifier, because a client requires
 * the metadata's `resource` to be exactly the URL it connected to. Both are
 * fixed by configuration; the Host header only chooses between them.
 *
 * Unset (the default) means today's behaviour: one origin, the app one.
 */

/**
 * The origin URLs in results are built on: this deployment's configured one
 * (`BETTER_AUTH_URL`). The request's own is wrong on the connector's separate
 * host, which serves none of the app's pages, and behind a proxy that forwards
 * to an internal address. It is used only when nothing is configured.
 */
export function publicAppOrigin(request: Request): string {
  return oauthIssuer() ?? new URL(request.url).origin;
}

/** The connector's path on every origin that serves it. */
export const CONNECTOR_PATH = "/mcp";

const LOOPBACK = /^(localhost|127\.0\.0\.1|\[::1\]|.+\.localhost)$/;

/**
 * `HYPEQUERY_APP_MCP_ORIGIN` as an origin, or undefined when it is unset or
 * invalid. Only a bare https origin is accepted (http on a loopback host, for
 * local development): a path, query, fragment or credentials make it invalid,
 * so a typo falls back to the app origin rather than to some other URL.
 */
export function appMcpOrigin(raw = process.env.HYPEQUERY_APP_MCP_ORIGIN): string | undefined {
  const value = raw?.trim();
  if (!value) return undefined;
  try {
    const url = new URL(value);
    const secure =
      url.protocol === "https:" || (url.protocol === "http:" && LOOPBACK.test(url.hostname));
    if (!secure || url.pathname !== "/" || url.search || url.hash) return undefined;
    if (url.username || url.password) return undefined;
    return url.origin;
  } catch {
    return undefined;
  }
}

/**
 * Why `HYPEQUERY_APP_MCP_ORIGIN` is unusable, for the server environment check.
 *
 * It must be a host of its own. The middleware serves only the connector on
 * that host, so naming the app origin (`BETTER_AUTH_URL`) would turn every
 * page and API route there into a 404: one origin is the unset default.
 */
export function appMcpOriginProblem(
  raw: string | undefined,
  cloudUrl?: string,
): string | undefined {
  if (!raw?.trim()) return undefined;
  const origin = appMcpOrigin(raw);
  if (!origin) {
    return "HYPEQUERY_APP_MCP_ORIGIN must be a bare https origin, such as https://mcp.example.com.";
  }
  let cloud: string | undefined;
  try {
    cloud = cloudUrl ? new URL(cloudUrl).origin : undefined;
  } catch {
    cloud = undefined;
  }
  return origin === cloud
    ? "HYPEQUERY_APP_MCP_ORIGIN must be a different origin from BETTER_AUTH_URL; leave it unset to serve the connector on the app origin only."
    : undefined;
}

function originOf(url: string): string {
  return new URL(url).origin;
}

/** Every origin serving the connector: the app origin first when configured, then the app's. */
export function connectorOrigins(issuer: string, appOrigin = appMcpOrigin()): readonly string[] {
  const cloud = originOf(issuer);
  return appOrigin && appOrigin !== cloud ? [appOrigin, cloud] : [cloud];
}

/** The connector's canonical URL: on the app origin when configured, else on the app's. */
export function connectorResource(issuer: string, appOrigin = appMcpOrigin()): string {
  return new URL(CONNECTOR_PATH, connectorOrigins(issuer, appOrigin)[0]).toString();
}

/** Every resource identifier the connector answers to, canonical first. */
export function connectorResources(issuer: string, appOrigin = appMcpOrigin()): readonly string[] {
  return connectorOrigins(issuer, appOrigin).map((origin) =>
    new URL(CONNECTOR_PATH, origin).toString(),
  );
}

/**
 * True when a Host header names the configured app origin. A trailing dot and
 * an explicit default port (`:443` on https, `:80` on http) are the same
 * host, so neither slips a request past the app host's wall to the app's pages.
 */
export function isAppMcpHost(host: string | null | undefined, appOrigin = appMcpOrigin()): boolean {
  if (!host || !appOrigin) return false;
  const origin = new URL(appOrigin);
  const defaultPort = origin.protocol === "https:" ? "443" : "80";
  const match = /^(.*?)\.?(?::(\d+))?$/.exec(host.trim().toLowerCase());
  if (!match) return false;
  const [, name, port] = match;
  const withPort = port && port !== defaultPort ? `${name}:${port}` : name;
  return withPort === origin.host;
}

/**
 * The connector origin a request arrived on: the app origin when its Host is
 * the app origin's, otherwise the app origin. Never anything else, whatever
 * the Host header says.
 */
export function connectorOriginFor(
  request: Request,
  issuer: string,
  appOrigin = appMcpOrigin(),
): string {
  const host = request.headers.get("host") ?? new URL(request.url).host;
  return appOrigin && isAppMcpHost(host, appOrigin) ? appOrigin : originOf(issuer);
}

/** The resource identifier for the connector on the origin a request arrived on. */
export function connectorResourceFor(
  request: Request,
  issuer: string,
  appOrigin = appMcpOrigin(),
): string {
  return new URL(CONNECTOR_PATH, connectorOriginFor(request, issuer, appOrigin)).toString();
}

/**
 * Paths the app origin serves: the connector and the OAuth discovery
 * documents a client reads before it has a token. Everything else on that
 * host is not found; sign-in and consent stay on the app origin, whose
 * cookies never reach this one.
 */
export const APP_MCP_HOST_PATHS: ReadonlySet<string> = new Set([
  CONNECTOR_PATH,
  `/.well-known/oauth-protected-resource${CONNECTOR_PATH}`,
  "/.well-known/oauth-authorization-server",
]);

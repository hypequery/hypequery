import { getPublicSuffix } from "tldts";

/** Origins one project may list; enough for production, staging and local hosts. */
export const MAX_ALLOWED_ORIGINS = 25;

// No IPv6 literals: CSP source expressions can't name them.
const LOCAL_HOST = /^(localhost|127\.0\.0\.1|[a-z0-9-]+\.localhost)$/;
const LABEL = "[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?";
const ORIGIN = new RegExp(`^(https?)://(\\*\\.)?(${LABEL}(?:\\.${LABEL})*)(?::(\\d{1,5}))?$`);

/** Whether a host is a suffix anyone can register under, from the Public Suffix List (both sections). */
function isPublicSuffix(host: string): boolean {
  return (
    host.split(".").length < 2 || getPublicSuffix(host, { allowPrivateDomains: true }) === host
  );
}

/**
 * An allowed origin in canonical form (`https://app.acme.com`,
 * `https://*.acme.com`, `http://localhost:3000`), or null when it isn't one.
 * https only, except for local hosts; no paths, credentials or default ports.
 * A wildcard covers subdomains of a registrable domain only: not of a public
 * suffix (`*.co.uk`, or a platform's like `*.vercel.app`), an IP or a local host.
 * Unicode hosts must be given in their punycode (`xn--`) form, as browsers send them.
 * The same form is valid in a CSP `frame-ancestors` list.
 */
export function normalizeAllowedOrigin(value: string): string | null {
  const match = ORIGIN.exec(value.trim().toLowerCase().replace(/\/$/, ""));
  if (!match) return null;
  const scheme = match[1]!;
  const wildcard = match[2];
  const host = match[3]!;
  const port = match[4];
  const local = LOCAL_HOST.test(host);
  if (scheme === "http" && !local) return null;
  if (wildcard && (local || /^[\d.]+$/.test(host) || isPublicSuffix(host))) return null;
  if (port !== undefined) {
    const number = Number(port);
    if (number < 1 || number > 65_535) return null;
  }
  const defaultPort = scheme === "https" ? "443" : "80";
  const portPart =
    port === undefined || Number(port) === Number(defaultPort) ? "" : `:${Number(port)}`;
  return `${scheme}://${wildcard ?? ""}${host}${portPart}`;
}

/**
 * Normalizes a list for storage: canonical, deduplicated, in the given order.
 * Returns the entries that aren't origins instead, so the caller can name them.
 */
export function normalizeAllowedOrigins(
  values: readonly string[],
):
  | { readonly ok: true; readonly origins: string[] }
  | { readonly ok: false; readonly invalid: string[] } {
  const invalid: string[] = [];
  const origins: string[] = [];
  for (const value of values) {
    const origin = normalizeAllowedOrigin(value);
    if (!origin) invalid.push(value);
    else if (!origins.includes(origin)) origins.push(origin);
  }
  return invalid.length > 0 ? { ok: false, invalid } : { ok: true, origins };
}

/** The canonical origin of an `Origin` request header, or null for `null` or anything malformed. */
export function requestOrigin(header: string | null): string | null {
  if (!header || header === "null") return null;
  try {
    const url = new URL(header);
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    return url.origin;
  } catch {
    return null;
  }
}

/** Whether a canonical request origin is one the list allows, by exact match or subdomain wildcard. */
export function isOriginAllowed(origin: string, allowed: readonly string[]): boolean {
  const url = new URL(origin);
  return allowed.some((entry) => {
    if (entry === origin) return true;
    const wildcard = /^(https?):\/\/\*\.([^:]+)(?::(\d+))?$/.exec(entry);
    if (!wildcard) return false;
    const [, scheme, base, port] = wildcard;
    return (
      url.protocol === `${scheme}:` &&
      url.port === (port ?? "") &&
      url.hostname.endsWith(`.${base}`)
    );
  });
}

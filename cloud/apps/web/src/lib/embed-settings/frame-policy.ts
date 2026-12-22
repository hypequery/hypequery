import { contentSecurityPolicy, EMBED_PATH } from "../../../security-headers.mjs";

const ENDPOINT_SLUG = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

/** The customer endpoint a hosted embed URL (`/embed/{endpointSlug}/…`) belongs to, if it is one. */
export function embedFrameEndpointSlug(pathname: string): string | null {
  if (pathname !== EMBED_PATH && !pathname.startsWith(`${EMBED_PATH}/`)) return null;
  const slug = pathname.slice(EMBED_PATH.length + 1).split("/")[0] ?? "";
  return ENDPOINT_SLUG.test(slug) ? slug : null;
}

/**
 * The origins a hosted embed page may be framed by: the project's allowed
 * origins, or `'none'` when it lists none or the endpoint is unknown.
 */
export function embedFrameAncestors(allowedOrigins: readonly string[] | null): string[] {
  // Stored origins were validated when saved; one CSP can't express (a row
  // edited by hand) is dropped rather than failing the page.
  const sources = (allowedOrigins ?? []).filter((origin) => {
    try {
      contentSecurityPolicy({ frameAncestors: [origin] });
      return true;
    } catch {
      return false;
    }
  });
  return sources.length > 0 ? sources : ["'none'"];
}

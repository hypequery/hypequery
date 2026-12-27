/** This deployment's canonical origin (`BETTER_AUTH_URL`), never the Host header. */
export function publicOrigin(canonicalUrl = process.env.BETTER_AUTH_URL): string | undefined {
  if (!canonicalUrl) return undefined;
  try {
    return new URL(canonicalUrl).origin;
  } catch {
    return undefined;
  }
}

/**
 * The origin URLs in results are built on: this deployment's configured one.
 * The request's own is wrong on the connector's separate host, which serves
 * none of the app's pages, and behind a proxy that forwards to an internal
 * address. It is used only when nothing is configured.
 */
export function publicAppOrigin(request: Request): string {
  return publicOrigin() ?? new URL(request.url).origin;
}

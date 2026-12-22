import { EMBED_SCRIPT, EMBED_SCRIPT_SHA256 } from "@hypequery/embed/internal/script";

/** The script's ETag: its content hash, so a new build is a new tag. */
export const EMBED_SCRIPT_ETAG = `"sha256-${EMBED_SCRIPT_SHA256}"`;

const HEADERS = {
  "Content-Type": "text/javascript; charset=utf-8",
  // The path names the protocol version, not the build: an hour fresh, then a
  // day served stale while it revalidates, so a fix reaches pages within the hour.
  "Cache-Control": "public, max-age=3600, stale-while-revalidate=86400",
  ETag: EMBED_SCRIPT_ETAG,
  "X-Content-Type-Options": "nosniff",
  // Public code, loadable from any page: with `crossorigin` and `integrity`
  // too, and on pages that require cross-origin resources to opt in.
  "Access-Control-Allow-Origin": "*",
  "Cross-Origin-Resource-Policy": "cross-origin",
} as const;

/**
 * The `<script>` build of `mountEmbed` on a project's customer origin:
 * `<script src="https://{slug}.hypequery.app/sdk/v2/embed.js">` sets
 * `window.hypequery.mountEmbed` on a page with no build step. It holds no
 * project data and reads nothing, so it is the same file for every project.
 */
export function handleEmbedScriptRequest(request: Request): Response {
  if (request.method !== "GET" && request.method !== "HEAD")
    return new Response(null, { status: 405, headers: { Allow: "GET, HEAD" } });
  const tags = request.headers.get("if-none-match");
  if (tags && tags.split(",").some((tag) => tag.trim().replace(/^W\//, "") === EMBED_SCRIPT_ETAG))
    return new Response(null, { status: 304, headers: HEADERS });
  return new Response(request.method === "HEAD" ? null : EMBED_SCRIPT, { headers: HEADERS });
}

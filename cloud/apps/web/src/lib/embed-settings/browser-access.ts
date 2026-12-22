import { allowedOrigins } from "./allowed-origins";
import { embedOriginRefused, embedPreflight, embedRequestOrigin, withEmbedCors } from "./cors";

/**
 * Runs an end-user embed request under the project's origin policy:
 * answers CORS preflights, refuses browsers from unlisted origins before the
 * request runs, and makes responses readable by listed ones. Server requests
 * (no Origin) pass as they are, without reading the list.
 */
export async function withEmbedOriginPolicy(
  request: Request,
  endpointSlug: string,
  handle: () => Promise<Response>,
  origins: Pick<typeof allowedOrigins, "get"> = allowedOrigins,
): Promise<Response> {
  if (request.method === "OPTIONS") return embedPreflight(request);
  const origin = await embedRequestOrigin(
    request,
    async () => (await origins.get(endpointSlug)) ?? [],
  );
  if (origin.kind === "refused") return embedOriginRefused(origin.origin);
  const response = await handle();
  return origin.kind === "allowed" ? withEmbedCors(response, origin.origin) : response;
}

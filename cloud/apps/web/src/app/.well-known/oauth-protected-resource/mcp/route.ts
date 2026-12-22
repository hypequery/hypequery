import { protectedResourceListingMetadata } from "@/lib/endpoints/app-listing";
import { connectorResourceFor } from "@/lib/endpoints/app-origin";
import { CONNECTOR_OAUTH_SCOPES } from "@/lib/connector/oauth";
import { buildProtectedResourceMetadata } from "@/lib/endpoints/protected-resource";
import { OAUTH_CORS_HEADERS, oauthIssuer } from "@/lib/mcp-oauth/metadata";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * RFC 9728 metadata for the member connector at `/mcp`: where a
 * client registers and sends the member to approve, and which scopes exist.
 *
 * `resource` is the connector on the origin asked: the app origin
 * (`mcp.hypequery.com`) when configured and asked there, else the app's, since
 * a client requires it to be exactly the URL it connected to. The
 * authorization server is the app's either way.
 */
export function GET(request: Request) {
  const issuer = oauthIssuer();
  if (!issuer) return new Response(null, { status: 404, headers: { "Cache-Control": "no-store" } });
  return Response.json(
    {
      ...buildProtectedResourceMetadata(
        connectorResourceFor(request, issuer),
        undefined,
        `${issuer}/api/auth`,
        CONNECTOR_OAUTH_SCOPES,
      ),
      ...protectedResourceListingMetadata(),
    },
    { headers: { ...OAUTH_CORS_HEADERS, "Cache-Control": "no-store" } },
  );
}

export function OPTIONS() {
  return new Response(null, { status: 204, headers: OAUTH_CORS_HEADERS });
}

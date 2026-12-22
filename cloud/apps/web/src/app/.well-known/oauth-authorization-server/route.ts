import { auth } from "@/auth";
import { clientAddressHeader } from "@/lib/http/client-address";
import { OAUTH_CORS_HEADERS, oauthIssuer } from "@/lib/mcp-oauth/metadata";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** RFC 8414 metadata. Unauthenticated: clients read it before they have anything. */
export async function GET(request: Request) {
  const issuer = oauthIssuer();
  if (!issuer) {
    return new Response(null, { status: 404, headers: { "Cache-Control": "no-store" } });
  }
  const metadata = await auth.handler(
    // Keyed by the caller, so no one can spend the metadata limit for every client.
    new Request(`${issuer}/api/auth/.well-known/oauth-authorization-server`, {
      headers: clientAddressHeader(request.headers),
    }),
  );
  const response = new Response(metadata.body, metadata);
  for (const [name, value] of Object.entries(OAUTH_CORS_HEADERS)) response.headers.set(name, value);
  return response;
}

export function OPTIONS() {
  return new Response(null, { status: 204, headers: OAUTH_CORS_HEADERS });
}

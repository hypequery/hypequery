import { validateProtocolDeploymentReleaseTarget } from "@hypequery/protocol";
import { liveGatewayTarget } from "@/lib/endpoints/route-target";
import {
  PROTECTED_RESOURCE_PREFIX,
  buildProtectedResourceMetadata,
  mcpResourceIdentifier,
} from "@/lib/endpoints/protected-resource";
import { OAUTH_CORS_HEADERS, oauthIssuer } from "@/lib/mcp-oauth/metadata";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type RouteContext = {
  params: Promise<{ project: string }>;
};

/**
 * RFC 9728 metadata for the MCP endpoint one path below this one.
 *
 * Unauthenticated on purpose: a client reads this *before* it has a credential,
 * which is the only reason it is useful. It therefore says nothing a caller
 * could not already guess from the URL they requested — no project identity, no
 * deployment state, or hint about whether that target exists.
 */
export async function GET(request: Request, context: RouteContext) {
  const { project } = await context.params;
  try {
    validateProtocolDeploymentReleaseTarget(liveGatewayTarget(project));
  } catch {
    return new Response(null, { status: 404, headers: { "Cache-Control": "no-store" } });
  }

  // The described resource is the MCP endpoint: this path without the
  // well-known prefix RFC 9728 inserts ahead of it. Stripped by position
  // rather than by substring, so the answer cannot depend on a path segment
  // that happens to repeat the prefix.
  const pathname = new URL(request.url).pathname;
  const resourcePath = pathname.startsWith(PROTECTED_RESOURCE_PREFIX)
    ? pathname.slice(PROTECTED_RESOURCE_PREFIX.length)
    : undefined;
  const resource = resourcePath === undefined ? undefined : mcpResourceIdentifier(resourcePath);
  if (resource === undefined) {
    return new Response(null, { status: 404, headers: { "Cache-Control": "no-store" } });
  }

  const issuer = oauthIssuer();
  return Response.json(
    buildProtectedResourceMetadata(resource, undefined, issuer ? `${issuer}/api/auth` : undefined),
    {
      headers: { ...OAUTH_CORS_HEADERS, "Cache-Control": "no-store" },
    },
  );
}

export function OPTIONS() {
  return new Response(null, { status: 204, headers: OAUTH_CORS_HEADERS });
}

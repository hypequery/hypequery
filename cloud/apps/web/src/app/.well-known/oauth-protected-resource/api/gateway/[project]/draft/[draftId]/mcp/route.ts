import {
  PROTECTED_RESOURCE_PREFIX,
  buildProtectedResourceMetadata,
  mcpResourceIdentifier,
} from "@/lib/endpoints/protected-resource";
import { OAUTH_CORS_HEADERS, oauthAuthorizationServerIssuer } from "@/lib/mcp-oauth/metadata";
import { readDraftDeploymentContract } from "@/lib/control-plane/drafts";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type RouteContext = {
  params: Promise<{ project: string; draftId: string }>;
};

/** RFC 9728 metadata for a draft's staging MCP endpoint, one path below this one. */
export async function GET(request: Request, context: RouteContext) {
  const { project, draftId } = await context.params;
  const notFound = () =>
    new Response(null, { status: 404, headers: { "Cache-Control": "no-store" } });
  if (!(await readDraftDeploymentContract(project, draftId))) return notFound();

  const pathname = new URL(request.url).pathname;
  const resourcePath = pathname.startsWith(PROTECTED_RESOURCE_PREFIX)
    ? pathname.slice(PROTECTED_RESOURCE_PREFIX.length)
    : undefined;
  const resource = resourcePath === undefined ? undefined : mcpResourceIdentifier(resourcePath);
  if (resource === undefined) return notFound();

  // The authorization server's own issuer, as the live endpoint's metadata names it: a client
  // refuses a server whose metadata gives another (RFC 8414 §3.3).
  return Response.json(
    buildProtectedResourceMetadata(resource, undefined, oauthAuthorizationServerIssuer()),
    { headers: { ...OAUTH_CORS_HEADERS, "Cache-Control": "no-store" } },
  );
}

export function OPTIONS() {
  return new Response(null, { status: 204, headers: OAUTH_CORS_HEADERS });
}

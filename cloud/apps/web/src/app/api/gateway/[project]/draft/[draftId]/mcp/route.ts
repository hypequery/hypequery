import { readDraftDeploymentContract } from "@/lib/control-plane/drafts";
import { rpcError } from "@/lib/mcp/http-boundary";
import {
  handleMcpDelete,
  handleMcpGet,
  handleMcpOptions,
  handleMcpPost,
  type McpRouteContext,
} from "@/lib/mcp/route-handler";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type RouteContext = { params: Promise<{ project: string; draftId: string }> };

/** Unknown, malformed and other-project drafts are one 404, before auth. */
async function resolve(context: RouteContext): Promise<McpRouteContext | Response> {
  const { project, draftId } = await context.params;
  const draft = await readDraftDeploymentContract(project, draftId);
  if (!draft) return rpcError(404, -32601, "No MCP endpoint is published for this target.");
  return { target: draft.target, readSnapshot: async () => draft, draftId: draft.draftId };
}

export async function POST(request: Request, context: RouteContext) {
  const resolved = await resolve(context);
  return resolved instanceof Response ? resolved : handleMcpPost(request, resolved);
}

export async function DELETE(request: Request, context: RouteContext) {
  const resolved = await resolve(context);
  return resolved instanceof Response ? resolved : handleMcpDelete(request, resolved);
}

export async function OPTIONS(request: Request, context: RouteContext) {
  const resolved = await resolve(context);
  return resolved instanceof Response ? resolved : handleMcpOptions(request, resolved);
}

export async function GET(request: Request, context: RouteContext) {
  const resolved = await resolve(context);
  return resolved instanceof Response ? resolved : handleMcpGet(request, resolved);
}

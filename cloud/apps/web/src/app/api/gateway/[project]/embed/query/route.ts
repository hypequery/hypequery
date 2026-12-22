import { handleEmbedQueryRequest } from "@/lib/embed-chat/query-handler";
import { liveGatewayTarget } from "@/lib/endpoints/route-target";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function POST(request: Request, context: { params: Promise<{ project: string }> }) {
  const { project } = await context.params;
  return handleEmbedQueryRequest(request, liveGatewayTarget(project));
}

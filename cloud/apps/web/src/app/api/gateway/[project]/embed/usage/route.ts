import { handleEmbedUsageRequest } from "@/lib/embed-chat/usage-handler";
import { liveGatewayTarget } from "@/lib/endpoints/route-target";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(request: Request, context: { params: Promise<{ project: string }> }) {
  const { project } = await context.params;
  return handleEmbedUsageRequest(request, liveGatewayTarget(project));
}

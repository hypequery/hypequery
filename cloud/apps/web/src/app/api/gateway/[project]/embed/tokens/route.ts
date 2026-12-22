import { handleEmbedTokenRequest } from "@/lib/embed-tokens/mint-handler";
import { liveGatewayTarget } from "@/lib/endpoints/route-target";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function POST(request: Request, context: { params: Promise<{ project: string }> }) {
  const { project } = await context.params;
  return handleEmbedTokenRequest(request, liveGatewayTarget(project));
}

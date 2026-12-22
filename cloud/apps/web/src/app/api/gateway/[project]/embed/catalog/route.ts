import { handleEmbedCatalogRequest } from "@/lib/embed-chat/catalog-handler";
import { liveGatewayTarget } from "@/lib/endpoints/route-target";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(request: Request, context: { params: Promise<{ project: string }> }) {
  const { project } = await context.params;
  return handleEmbedCatalogRequest(request, liveGatewayTarget(project));
}

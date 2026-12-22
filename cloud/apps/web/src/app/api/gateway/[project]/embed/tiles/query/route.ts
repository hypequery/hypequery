import { handleEmbedTileRequest } from "@/lib/embed-chat/tile-handler";
import { liveGatewayTarget } from "@/lib/endpoints/route-target";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** A draft dashboard tile, run as on the customer's own origin (`/embed/tiles/query`). */
export async function POST(request: Request, context: { params: Promise<{ project: string }> }) {
  const { project } = await context.params;
  return handleEmbedTileRequest(request, liveGatewayTarget(project), { kind: "draft" });
}

import { handleAnalysesRequest } from "@/lib/analyses/handler";
import { handleEmbedTileRequest } from "@/lib/embed-chat/tile-handler";
import { liveGatewayTarget } from "@/lib/endpoints/route-target";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

async function dashboards(
  request: Request,
  context: { params: Promise<{ project: string; path?: string[] }> },
) {
  const { project, path = [] } = await context.params;
  const target = liveGatewayTarget(project);
  // One of a dashboard's tiles, run on the server: `{dashboardId}/tiles/{tileId}/query`.
  const [dashboardId, tiles, tileId, query] = path;
  if (path.length === 4 && dashboardId && tiles === "tiles" && tileId && query === "query")
    return handleEmbedTileRequest(request, target, { kind: "saved", dashboardId, tileId });
  return handleAnalysesRequest(request, target, path);
}

export const GET = dashboards;
export const POST = dashboards;
export const PUT = dashboards;
export const DELETE = dashboards;

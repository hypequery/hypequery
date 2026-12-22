import { handleAnalysesRequest } from "@/lib/analyses/handler";
import { liveGatewayTarget } from "@/lib/endpoints/route-target";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

async function dashboards(
  request: Request,
  context: { params: Promise<{ project: string; path?: string[] }> },
) {
  const { project, path } = await context.params;
  return handleAnalysesRequest(request, liveGatewayTarget(project), path ?? []);
}

export const GET = dashboards;
export const POST = dashboards;
export const PUT = dashboards;
export const DELETE = dashboards;

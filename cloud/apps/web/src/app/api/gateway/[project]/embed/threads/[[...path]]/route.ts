import { handleThreadsRequest } from "@/lib/embed-chat/handler";
import { liveGatewayTarget } from "@/lib/endpoints/route-target";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 300;

async function threads(
  request: Request,
  context: { params: Promise<{ project: string; path?: string[] }> },
) {
  const { project, path } = await context.params;
  return handleThreadsRequest(request, liveGatewayTarget(project), path ?? []);
}

export const GET = threads;
export const POST = threads;
export const DELETE = threads;

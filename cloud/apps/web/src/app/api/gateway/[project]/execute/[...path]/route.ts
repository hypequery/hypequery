import { readActiveDeploymentContract } from "@/lib/control-plane/active-contract";
import { handleExecuteRequest } from "@/lib/gateway/execute-handler";
import { liveGatewayTarget } from "@/lib/endpoints/route-target";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

async function execute(
  request: Request,
  context: { params: Promise<{ project: string; path: string[] }> },
) {
  const { project, path } = await context.params;
  return handleExecuteRequest(request, path, {
    target: liveGatewayTarget(project),
    readSnapshot: readActiveDeploymentContract,
  });
}

export const GET = execute;
export const POST = execute;
export const PUT = execute;
export const PATCH = execute;
export const DELETE = execute;
export const OPTIONS = execute;

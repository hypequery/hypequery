import { handleResourceRequest } from "@/lib/gateway/resource-handler";
import { readActiveDeploymentContract } from "@/lib/control-plane/active-contract";
import { liveGatewayTarget } from "@/lib/endpoints/route-target";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(
  request: Request,
  context: { params: Promise<{ project: string; resource: string }> },
) {
  const { project, resource } = await context.params;
  return handleResourceRequest(request, resource, {
    target: liveGatewayTarget(project),
    readSnapshot: readActiveDeploymentContract,
  });
}

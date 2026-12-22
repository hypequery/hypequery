import { handleDeploymentControlPlaneRequest } from "@/lib/control-plane";
import { handleLiveDeploymentRequest } from "@/lib/control-plane/live-source";
import {
  deploymentRouteNotFound,
  deploymentRouteProjectsOnly,
  parseDeploymentRoute,
  toCoreDeploymentRequest,
} from "@/lib/control-plane/protocol-route";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * `/v1/deployments/submissions` and `/v1/deployments/targets/{project}/{action}`.
 * The app serves the live resources itself and hands the rest to Core's handler
 * at its internal target path. `/targets/{project}/production/{action}` is an
 * alias kept for published CLIs; any other environment segment is a 410.
 */
async function handle(request: Request): Promise<Response> {
  const route = parseDeploymentRoute(new URL(request.url).pathname);
  if (!route) return deploymentRouteNotFound();
  if (route.kind === "environment") return deploymentRouteProjectsOnly();
  if (route.kind === "submissions") return handleDeploymentControlPlaneRequest(request);
  const live = await handleLiveDeploymentRequest(request);
  return live ?? handleDeploymentControlPlaneRequest(toCoreDeploymentRequest(request, route));
}

export const GET = handle;
export const POST = handle;
export const PUT = handle;

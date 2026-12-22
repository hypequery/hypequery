import { readActiveDeploymentContract } from "@/lib/control-plane/active-contract";
import { handleExecuteRequest } from "@/lib/gateway/execute-handler";
import { liveGatewayTarget } from "@/lib/endpoints/route-target";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * Funnels and retention on an event dataset (AN-V3, RFC 0027):
 * `POST /api/gateway/{project}/events/{endpoint path}` with
 * `{ "kind": "funnel" | "retention", … }`. Authenticated, admitted, metered
 * and logged exactly as the dataset's own execute route (`event-dispatch.ts`).
 */
async function events(
  request: Request,
  context: { params: Promise<{ project: string; path: string[] }> },
) {
  const { project, path } = await context.params;
  return handleExecuteRequest(request, path, {
    target: liveGatewayTarget(project),
    readSnapshot: readActiveDeploymentContract,
    operation: "events",
  });
}

export const POST = events;

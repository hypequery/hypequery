import { readActiveDeploymentContract } from "@/lib/control-plane/active-contract";
import { liveGatewayTarget } from "@/lib/endpoints/route-target";
import {
  handleMcpDelete,
  handleMcpGet,
  handleMcpOptions,
  handleMcpPost,
} from "@/lib/mcp/route-handler";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
// `ask` runs a whole assistant turn.
export const maxDuration = 300;

type RouteContext = {
  params: Promise<{ project: string }>;
};

async function resolve(context: RouteContext) {
  const { project } = await context.params;
  return { target: liveGatewayTarget(project), readSnapshot: readActiveDeploymentContract };
}

export async function POST(request: Request, context: RouteContext) {
  return handleMcpPost(request, await resolve(context));
}

export async function DELETE(request: Request, context: RouteContext) {
  return handleMcpDelete(request, await resolve(context));
}

export async function OPTIONS(request: Request, context: RouteContext) {
  return handleMcpOptions(request, await resolve(context));
}

export async function GET(request: Request, context: RouteContext) {
  return handleMcpGet(request, await resolve(context));
}

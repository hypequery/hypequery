import { handleEmbedTenantSyncRequest } from "@/lib/customer-access/tenant-sync-handler";
import { liveGatewayTarget } from "@/lib/endpoints/route-target";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function POST(request: Request, context: { params: Promise<{ project: string }> }) {
  const { project } = await context.params;
  return handleEmbedTenantSyncRequest(request, liveGatewayTarget(project));
}

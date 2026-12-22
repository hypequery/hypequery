import { NextResponse } from "next/server";
import { readDraftDeploymentContract } from "@/lib/control-plane/drafts";
import { handleResourceRequest } from "@/lib/gateway/resource-handler";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(
  request: Request,
  context: { params: Promise<{ project: string; draftId: string; resource: string }> },
) {
  const { project, draftId, resource } = await context.params;
  // Unknown, malformed and other-project drafts are one 404, before auth.
  const draft = await readDraftDeploymentContract(project, draftId);
  if (!draft) {
    return NextResponse.json(
      { error: { code: "HQ_CLOUD_GATEWAY_NOT_FOUND", message: "Gateway resource not found." } },
      { status: 404, headers: { "Cache-Control": "no-store" } },
    );
  }
  return handleResourceRequest(request, resource, {
    target: draft.target,
    readSnapshot: async () => draft,
  });
}

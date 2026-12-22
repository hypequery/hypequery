import { NextResponse } from "next/server";
import { readDraftDeploymentContract } from "@/lib/control-plane/drafts";
import { handleExecuteRequest } from "@/lib/gateway/execute-handler";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

async function execute(
  request: Request,
  context: { params: Promise<{ project: string; draftId: string; path: string[] }> },
) {
  const { project, draftId, path } = await context.params;
  // Unknown, malformed and other-project drafts are one 404, before auth.
  const draft = await readDraftDeploymentContract(project, draftId);
  if (!draft) {
    return NextResponse.json(
      { error: { code: "HQ_CLOUD_GATEWAY_NOT_FOUND", message: "Gateway resource not found." } },
      { status: 404, headers: { "Cache-Control": "no-store" } },
    );
  }
  return handleExecuteRequest(request, path, {
    target: draft.target,
    readSnapshot: async () => draft,
    draftId: draft.draftId,
  });
}

export const GET = execute;
export const POST = execute;
export const PUT = execute;
export const PATCH = execute;
export const DELETE = execute;
export const OPTIONS = execute;

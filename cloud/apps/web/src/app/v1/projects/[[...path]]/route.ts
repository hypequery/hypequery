import { handleOperationRequest } from "@/lib/operations/http";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type Params = { params: Promise<{ path?: string[] }> };

async function handle(request: Request, { params }: Params) {
  const { path = [] } = await params;
  return handleOperationRequest(request, ["projects", ...path]);
}

export const GET = handle;
export const POST = handle;
export const PUT = handle;
export const PATCH = handle;
export const DELETE = handle;

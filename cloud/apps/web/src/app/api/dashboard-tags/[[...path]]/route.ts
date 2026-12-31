import { handleTagsRequest } from "@/lib/dashboards/tag-handler";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type Context = { params: Promise<{ path?: string[] }> };

async function handle(request: Request, { params }: Context) {
  return handleTagsRequest(request, (await params).path ?? []);
}

export const GET = handle;
export const POST = handle;
export const PUT = handle;
export const DELETE = handle;

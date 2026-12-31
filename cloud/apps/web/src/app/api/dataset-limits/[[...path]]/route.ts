import { handleLimitChange } from "@/ee/dataset-access/handler";
import { handleLimitRemoval } from "@/lib/dataset-access/limit-handler";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type Context = { params: Promise<{ path?: string[] }> };

/** Limiting a dataset, and opening it to groups: checks the entitlement itself. */
async function change(request: Request, { params }: Context) {
  return handleLimitChange(request, (await params).path ?? []);
}

export const POST = change;
export const PUT = change;

/** Taking access away, or ending a limit, with or without a licence. */
export async function DELETE(request: Request, { params }: Context) {
  return handleLimitRemoval(request, (await params).path ?? []);
}

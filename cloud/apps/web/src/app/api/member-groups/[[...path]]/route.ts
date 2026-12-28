import { handleGroupChange } from "@/ee/dashboard-access/handler";
import { handleGroupRemoval } from "@/lib/dashboards/group-handler";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type Context = { params: Promise<{ path?: string[] }> };

/** Making groups and giving them access: checks the entitlement itself. */
async function change(request: Request, { params }: Context) {
  return handleGroupChange(request, (await params).path ?? []);
}

export const POST = change;
export const PUT = change;

/** Taking access away, with or without a licence. */
export async function DELETE(request: Request, { params }: Context) {
  return handleGroupRemoval(request, (await params).path ?? []);
}

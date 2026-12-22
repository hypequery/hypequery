import { z } from "zod";
import { embedTenantPatchSchema } from "@/lib/embed-access/schemas";
import { removeTenant, updateTenant } from "@/lib/customer-access/tenant-service";
import { readEmbedTenant } from "@/lib/embed-access/store";
import { embedJson, embedRequestContext, readEmbedJson } from "@/lib/embed-access/route-context";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type Context = { params: Promise<{ tenantId: string }> };
const idSchema = z.string().uuid();

/** One customer, for its page in Settings › Customer access › Customers. */
export async function GET(request: Request, { params }: Context) {
  const context = await embedRequestContext(request, "view");
  if (context instanceof Response) return context;
  const id = idSchema.safeParse((await params).tenantId);
  if (!id.success) return embedJson({ error: "Customer not found." }, 404);
  try {
    const tenant = await readEmbedTenant(context.projectId, id.data);
    if (!tenant) return embedJson({ error: "Customer not found." }, 404);
    return embedJson({ tenant });
  } catch {
    return embedJson({ error: "Could not load the customer." }, 500);
  }
}

export async function PATCH(request: Request, { params }: Context) {
  const context = await embedRequestContext(request, "manage");
  if (context instanceof Response) return context;
  const id = idSchema.safeParse((await params).tenantId);
  if (!id.success) return embedJson({ error: "Customer not found." }, 404);
  const body = await readEmbedJson(request);
  if (body instanceof Response) return body;
  const parsed = embedTenantPatchSchema.safeParse(body);
  if (!parsed.success) return embedJson({ error: "Change the name or whether it's enabled." }, 400);
  try {
    const tenant = await updateTenant(context.projectId, id.data, parsed.data, context.userId);
    if (!tenant) return embedJson({ error: "Customer not found." }, 404);
    return embedJson({ tenant });
  } catch {
    return embedJson({ error: "Could not update the customer." }, 500);
  }
}

export async function DELETE(request: Request, { params }: Context) {
  const context = await embedRequestContext(request, "manage");
  if (context instanceof Response) return context;
  const id = idSchema.safeParse((await params).tenantId);
  if (!id.success) return embedJson({ error: "Customer not found." }, 404);
  try {
    if (!(await removeTenant(context.projectId, id.data, context.userId))) {
      return embedJson({ error: "Customer not found." }, 404);
    }
    return embedJson({ deleted: true });
  } catch {
    return embedJson({ error: "Could not remove the customer." }, 500);
  }
}

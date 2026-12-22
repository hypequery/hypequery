import { z } from "zod";
import { listEndUsers } from "@/lib/embed-access/end-users";
import { readEmbedTenant } from "@/lib/embed-access/store";
import { embedJson, embedRequestContext } from "@/lib/embed-access/route-context";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type Context = { params: Promise<{ tenantId: string }> };
const idSchema = z.string().uuid();

/**
 * One customer's users and what they've done, for its page in Settings ›
 * Customer access › Customers. Their identifiers need `embed:manage`, as the MCP
 * connections list does.
 */
export async function GET(request: Request, { params }: Context) {
  // A read: view access, with embed:manage for the identifiers (no same-origin check, as for GETs).
  const context = await embedRequestContext(request, "view", "embed:manage");
  if (context instanceof Response) return context;
  const id = idSchema.safeParse((await params).tenantId);
  if (!id.success) return embedJson({ error: "Customer not found." }, 404);
  try {
    const tenant = await readEmbedTenant(context.projectId, id.data);
    if (!tenant) return embedJson({ error: "Customer not found." }, 404);
    return embedJson({ users: await listEndUsers(context.projectId, tenant.tenantKey) });
  } catch {
    return embedJson({ error: "Could not load the customer's users." }, 500);
  }
}

import { embedTenantInputSchema } from "@/lib/embed-access/schemas";
import {
  EmbedAccessConflictError,
  createEmbedTenant,
  listEmbedTenants,
} from "@/lib/embed-access/store";
import { embedJson, embedRequestContext, readEmbedJson } from "@/lib/embed-access/route-context";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(request: Request) {
  const context = await embedRequestContext(request, "view");
  if (context instanceof Response) return context;
  try {
    return embedJson({ tenants: await listEmbedTenants(context.projectId) });
  } catch {
    return embedJson({ error: "Could not load customers." }, 500);
  }
}

export async function POST(request: Request) {
  const context = await embedRequestContext(request, "manage");
  if (context instanceof Response) return context;
  const body = await readEmbedJson(request);
  if (body instanceof Response) return body;
  const parsed = embedTenantInputSchema.safeParse(body);
  if (!parsed.success) {
    return embedJson({ error: "Enter a customer ID (letters, digits, . _ : -) and a name." }, 400);
  }
  try {
    return embedJson({ tenant: await createEmbedTenant(context.projectId, parsed.data) }, 201);
  } catch (error) {
    if (error instanceof EmbedAccessConflictError) {
      return embedJson({ error: "A customer with that ID is already registered." }, 409);
    }
    return embedJson({ error: "Could not add the customer." }, 500);
  }
}

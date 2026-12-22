import { z } from "zod";
import { userActor } from "@/lib/audit/events";
import { embedJson, embedRequestContext } from "@/lib/embed-access/route-context";
import { listTenantMcpGrants, revokeTenantMcpGrantsForTenant } from "@/lib/tenant-mcp/grant-store";
import { TENANT_ID } from "@/lib/id-patterns";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const tenantKeySchema = z.string().regex(TENANT_ID);

/**
 * Tenants' users signed in to MCP, by tenant and user. Lists the
 * end users' identifiers, so only those who may change embed settings see it.
 */
export async function GET(request: Request) {
  const context = await embedRequestContext(request, "view", "embed:manage");
  if (context instanceof Response) return context;
  try {
    return embedJson({ grants: await listTenantMcpGrants(context.projectId) });
  } catch {
    return embedJson({ error: "Could not load MCP connections." }, 500);
  }
}

/** Ends every MCP connection of one tenant: `?tenantKey=…`. */
export async function DELETE(request: Request) {
  const context = await embedRequestContext(request, "manage");
  if (context instanceof Response) return context;
  const tenantKey = tenantKeySchema.safeParse(new URL(request.url).searchParams.get("tenantKey"));
  if (!tenantKey.success) return embedJson({ error: "Name the customer by its ID." }, 400);
  try {
    const revoked = await revokeTenantMcpGrantsForTenant(
      context.projectId,
      tenantKey.data,
      userActor(context.userId),
    );
    return embedJson({ revoked });
  } catch {
    return embedJson({ error: "Could not end the customer's MCP connections." }, 500);
  }
}

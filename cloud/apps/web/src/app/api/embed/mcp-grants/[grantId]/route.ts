import { z } from "zod";
import { userActor } from "@/lib/audit/events";
import { embedJson, embedRequestContext } from "@/lib/embed-access/route-context";
import { revokeTenantMcpGrant } from "@/lib/tenant-mcp/grant-store";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type Context = { params: Promise<{ grantId: string }> };

/** Ends one tenant user's MCP connection; it stops on its next call. */
export async function DELETE(request: Request, { params }: Context) {
  const context = await embedRequestContext(request, "manage");
  if (context instanceof Response) return context;
  const id = z
    .string()
    .uuid()
    .safeParse((await params).grantId);
  if (!id.success) return embedJson({ error: "Connection not found." }, 404);
  try {
    return (await revokeTenantMcpGrant(context.projectId, id.data, userActor(context.userId)))
      ? embedJson({ revoked: true })
      : embedJson({ error: "Connection not found." }, 404);
  } catch {
    return embedJson({ error: "Could not end the connection." }, 500);
  }
}

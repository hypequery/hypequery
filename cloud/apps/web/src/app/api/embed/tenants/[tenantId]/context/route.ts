import { z } from "zod";
import { embedJson, embedRequestContext, readNoteBody } from "@/lib/customer-context/route";
import { readTenantNote, writeTenantNote } from "@/lib/customer-context/store";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type Context = { params: Promise<{ tenantId: string }> };
const idSchema = z.string().uuid();

/** One customer's note for the model (decision 0024). */
export async function GET(request: Request, { params }: Context) {
  const context = await embedRequestContext(request, "view");
  if (context instanceof Response) return context;
  const id = idSchema.safeParse((await params).tenantId);
  if (!id.success) return embedJson({ error: "Customer not found." }, 404);
  try {
    const note = await readTenantNote(context.projectId, id.data);
    if (note === undefined) return embedJson({ error: "Customer not found." }, 404);
    return embedJson({ note });
  } catch {
    return embedJson({ error: "Could not load the note." }, 500);
  }
}

/** Replaces it; empty or null clears it. Owners and Admins only (`embed:manage`). */
export async function PUT(request: Request, { params }: Context) {
  const context = await embedRequestContext(request, "manage");
  if (context instanceof Response) return context;
  const id = idSchema.safeParse((await params).tenantId);
  if (!id.success) return embedJson({ error: "Customer not found." }, 404);
  const note = await readNoteBody(request);
  if (note instanceof Response) return note;
  try {
    if (!(await writeTenantNote(context.projectId, id.data, note))) {
      return embedJson({ error: "Customer not found." }, 404);
    }
    return embedJson({ note });
  } catch {
    return embedJson({ error: "Could not save the note." }, 500);
  }
}

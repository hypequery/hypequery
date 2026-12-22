import { embedJson, embedRequestContext, readNoteBody } from "@/lib/customer-context/route";
import {
  listTenantIdsWithNotes,
  readAllCustomersNote,
  writeAllCustomersNote,
} from "@/lib/customer-context/store";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * The project's all-customers note for the model (decision 0024), and
 * which customers have a note of their own, for the Context page's list.
 */
export async function GET(request: Request) {
  const context = await embedRequestContext(request, "view");
  if (context instanceof Response) return context;
  try {
    const [note, tenantsWithNotes] = await Promise.all([
      readAllCustomersNote(context.projectId),
      listTenantIdsWithNotes(context.projectId),
    ]);
    return embedJson({ note, tenantsWithNotes });
  } catch {
    return embedJson({ error: "Could not load the note." }, 500);
  }
}

/** Replaces it; empty or null clears it. Owners and Admins only (`embed:manage`). */
export async function PUT(request: Request) {
  const context = await embedRequestContext(request, "manage");
  if (context instanceof Response) return context;
  const note = await readNoteBody(request);
  if (note instanceof Response) return note;
  try {
    await writeAllCustomersNote(context.projectId, note);
    return embedJson({ note });
  } catch {
    return embedJson({ error: "Could not save the note." }, 500);
  }
}

import { embedJson, embedRequestContext, readEmbedJson } from "@/lib/embed-access/route-context";
import { MAX_CONTEXT_NOTE_CHARACTERS, sanitizeContextNote } from "./note";

/** The body of a note write: `{ "note": "text" }`; empty or null clears it. */
export async function readNoteBody(request: Request): Promise<string | null | Response> {
  const body = await readEmbedJson(request);
  if (body instanceof Response) return body;
  if (typeof body !== "object" || body === null || !("note" in body)) {
    return embedJson({ error: "Send the note as { note: text }; empty clears it." }, 400);
  }
  const result = sanitizeContextNote((body as { note: unknown }).note);
  if (!result.ok) {
    return embedJson(
      {
        error:
          result.reason === "too_long"
            ? `Keep the note under ${MAX_CONTEXT_NOTE_CHARACTERS.toLocaleString("en-US")} characters.`
            : "The note must be text.",
      },
      400,
    );
  }
  return result.note;
}

export { embedRequestContext, embedJson };

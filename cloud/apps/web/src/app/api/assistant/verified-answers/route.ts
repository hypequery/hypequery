import { z } from "zod";

import { removeVerifiedAnswer } from "@/lib/chat-record/feedback";
import { readJson } from "@/lib/http/bounded-body";
import { authorizeSemanticDraftRequest, json } from "@/lib/semantic-draft/request";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const removeSchema = z.object({ id: z.string().uuid() }).strict();

/**
 * Removes a verified answer: chat stops reading it at once. Editors
 * only, from the Explain panel where a reading follows it.
 */
export async function DELETE(request: Request) {
  const auth = await authorizeSemanticDraftRequest(request, true, "deployment:publish");
  if (auth.response) return auth.response;
  const body = removeSchema.safeParse(await readJson(request));
  if (!body.success) return json({ error: "Name the verified answer to remove." }, 400);
  return (await removeVerifiedAnswer(auth.target.project.id, body.data.id, auth.userId))
    ? json({ removed: true })
    : json({ error: "That verified answer is gone." }, 404);
}

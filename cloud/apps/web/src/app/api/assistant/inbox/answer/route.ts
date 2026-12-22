import { z } from "zod";
import { feedbackAnswerRef } from "@/lib/chat-record/feedback";
import { readFlaggedAnswer } from "@/lib/chat-record/store";
import { authorizeSemanticDraftRequest, json } from "@/lib/semantic-draft/request";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const id = z.string().uuid();

/**
 * The answer an Inbox item is about (`?id=` a feedback item), for Developers
 * and Admins: the question and the answer as it was recorded, so the card can
 * run it again. The member chose to flag or send this answer; the rest of
 * their chat, and its trace, stay private to them. A customer's answer is
 * scoped to that customer, so it isn't run here as an Editor.
 */
export async function GET(request: Request) {
  const auth = await authorizeSemanticDraftRequest(request, false, "deployment:publish");
  if (auth.response) return auth.response;
  const parsed = id.safeParse(new URL(request.url).searchParams.get("id"));
  if (!parsed.success) return json({ error: "Send an Inbox item's id." }, 400);
  const projectId = auth.target.project.id;
  try {
    const ref = await feedbackAnswerRef(projectId, parsed.data);
    if (!ref) return json({ error: "That item isn't in your Inbox." }, 404);
    if (ref.tenantId)
      return json(
        { error: "A customer's answer is scoped to them, so it can't be opened here." },
        404,
      );
    const found = ref.recordId
      ? await readFlaggedAnswer(projectId, ref.recordId, ref.answerId)
      : null;
    if (!found) return json({ error: "The chat this answer was in has been deleted." }, 404);
    return json(found);
  } catch (error) {
    console.error("Reading an inbox item's answer failed.", error);
    return json({ error: "Could not load the answer." }, 500);
  }
}

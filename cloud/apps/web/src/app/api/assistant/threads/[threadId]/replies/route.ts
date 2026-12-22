import { z } from "zod";
import { sentRepliesInThread } from "@/lib/chat-record/feedback";
import { authorizeSemanticDraftRequest, json } from "@/lib/semantic-draft/request";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type Params = { params: Promise<{ threadId: string }> };
const threadId = z.string().uuid();

/**
 * Where each answer the member sent to the team stands, for its card: "Sent
 * to your team", "Reviewed by your team: the answer is right". Only
 * the member's own chat and their own sent items.
 */
export async function GET(request: Request, { params }: Params) {
  const auth = await authorizeSemanticDraftRequest(request, false, "chat:ask");
  if (auth.response) return auth.response;
  const id = threadId.safeParse((await params).threadId);
  if (!id.success) return json({ replies: {} });
  const replies = await sentRepliesInThread(
    { projectId: auth.target.project.id, userId: auth.userId },
    id.data,
  );
  return json({ replies });
}

import { listPublishedThreads, readDraftThread } from "@/lib/assistant/threads";
import { threadView } from "@/lib/assistant/mode";
import { authorizeSemanticDraftRequest, json } from "@/lib/semantic-draft/request";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * The member's Published chats for the Chats sidebar, or, with a draft
 * selected, their chat in that draft (null until they first send).
 */
export async function GET(request: Request) {
  const auth = await authorizeSemanticDraftRequest(request, false, "chat:ask");
  if (auth.response) return auth.response;
  const owner = { projectId: auth.target.project.id, userId: auth.userId };
  try {
    if (auth.draftId) {
      const thread = await readDraftThread(owner, auth.draftId);
      return json({ thread: thread ? threadView(thread) : null });
    }
    // The sidebar asks for the first `limit` chats; "Show more" asks for more.
    const limit = Number(new URL(request.url).searchParams.get("limit")) || undefined;
    const { threads, hasMore } = await listPublishedThreads(owner, { limit });
    return json({
      hasMore,
      threads: threads.map((thread) => ({
        ...thread,
        lastActivityAt: thread.lastActivityAt.toISOString(),
        pinnedAt: thread.pinnedAt?.toISOString() ?? null,
      })),
    });
  } catch (error) {
    console.error("Listing assistant threads failed.", error);
    return json({ error: "Could not load your chats." }, 500);
  }
}

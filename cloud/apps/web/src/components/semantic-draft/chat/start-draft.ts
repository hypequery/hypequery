import type { DraftState } from "@/lib/semantic-draft/draft-state";
import { errorOf } from "@/lib/semantic-draft/client/fetch";
import { storeChatHandoff } from "./chat-handoff";

/** Starts a draft from what's live; its id. Throws with the server's reason. */
export async function startDraftFromLive(): Promise<string> {
  const response = await fetch("/api/semantic-draft", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ action: "start-from-live" }),
  });
  if (!response.ok) throw new Error(await errorOf(response, "Could not start a draft."));
  return ((await response.json()) as DraftState).deploymentDraftId;
}

/**
 * Seeds the draft's chat with `message`, sent on arrival, and returns the
 * draft's address; the caller navigates there.
 */
export function handOffToDraft(draftId: string, message: string) {
  storeChatHandoff({ draftId, message, started: true });
  window.dispatchEvent(new Event("hypequery:drafts-refresh"));
  return `/chat?draft=${encodeURIComponent(draftId)}`;
}

import type { DraftState } from "@/lib/semantic-draft/draft-state";
import { announceDraftsChanged } from "@/lib/client/drafts-refresh";
import { draftJson } from "@/lib/semantic-draft/client/fetch";
import { storeChatHandoff } from "./chat-handoff";

/** Starts a draft from what's live; its id. Throws with the server's reason. */
export async function startDraftFromLive(): Promise<string> {
  const { deploymentDraftId } = await draftJson<DraftState>("/api/semantic-draft", {
    json: { action: "start-from-live" },
    fallback: "Could not start a draft.",
  });
  return deploymentDraftId;
}

/**
 * Seeds the draft's chat with `message`, sent on arrival, and returns the
 * draft's address; the caller navigates there. `started` says the draft was
 * just started for it, rather than being one that already existed.
 */
export function handOffToDraft(draftId: string, message: string, { started = true } = {}) {
  storeChatHandoff({ draftId, message, started });
  announceDraftsChanged();
  return `/chat?draft=${encodeURIComponent(draftId)}`;
}

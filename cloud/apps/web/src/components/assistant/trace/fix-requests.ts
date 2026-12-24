import type { Cause, Fix } from "@/lib/chat-record/fix";
import { draftJson } from "@/lib/semantic-draft/client/fetch";

const FALLBACK = "That didn't work. Try again.";

/** The step of an answer a fix is for. */
type Step = { readonly answerId: string; readonly partId?: string | undefined };

export type SavedFix = {
  readonly draftId: string;
  readonly draftName: string;
  /** The draft's revision right after the save, which Undo needs. */
  readonly revision: number;
  /** A model change, which the draft's assistant has to build. */
  readonly request?: string;
};

/** Puts a fix into a draft; nothing is live until that draft is published. */
export const saveFixToDraft = (
  body: Step & { readonly fix: Fix; readonly cause: Cause; readonly draftId: string },
) => draftJson<SavedFix>("/api/assistant/fixes", { json: body, fallback: FALLBACK });

/** Takes a saved fix back out of its draft, while nothing has changed there since. */
export const undoSavedFix = (body: {
  readonly answerId: string;
  readonly draftId: string;
  readonly revision: number;
}) => draftJson("/api/assistant/fixes/undo", { json: body, fallback: "Couldn't undo it." });

/** Sends a fix to the team's Inbox, for a member who can't edit drafts. */
export const sendCorrection = (
  body: Step & { readonly note: string; readonly fix?: Fix | undefined },
) => draftJson("/api/assistant/corrections", { json: body, fallback: FALLBACK });

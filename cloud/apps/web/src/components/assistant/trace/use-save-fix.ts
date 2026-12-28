"use client";

import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { storeChatHandoff } from "@/components/semantic-draft/chat/chat-handoff";
import type { Cause, Fix } from "@/lib/chat-record/fix";
import { announceDraftsChanged } from "@/lib/client/drafts-refresh";
import { errorMessage } from "@/lib/client/error-message";
import { useAsyncAction } from "@/lib/client/use-async-action";
import { sendToChat } from "@/lib/semantic-draft/client/chat-events";
import { draftHrefFor, resolveDraft, type DraftChoice } from "./correction-draft";
import { saveFixToDraft, undoSavedFix } from "./fix-requests";
import { toastSaved } from "./saved-toast";
import { useTraceDraft } from "./trace-draft-context";

/** A correction saved into a draft, shown under the steps until it is published. */
export type StagedCorrection = {
  readonly draftId: string;
  readonly draftName?: string;
  readonly fix: Fix;
  /** The draft's revision right after it was saved, while Undo can still take it back. */
  readonly revision?: number;
};

/** Opens a draft: its editor when the trace sits beside it, otherwise `href`. */
export function useOpenDraft() {
  const router = useRouter();
  const inDraft = useTraceDraft();
  return (draftId: string, href: string) =>
    inDraft?.draftId === draftId ? inDraft.onOpen() : router.push(href);
}

/** Undo for a saved fix. A failure is a toast, since Undo may be pressed from one. */
export function useUndoFix({ answerId, onUndone }: { answerId: string; onUndone: () => void }) {
  const inDraft = useTraceDraft();
  const { run, running } = useAsyncAction();
  const undo = (saved: { readonly draftId: string; readonly revision: number }) =>
    run(async () => {
      try {
        await undoSavedFix({ answerId, draftId: saved.draftId, revision: saved.revision });
      } catch (failure) {
        toast.error("Couldn't undo it", { description: errorMessage(failure) });
        return false;
      }
      announceDraftsChanged();
      if (inDraft?.draftId === saved.draftId) inDraft.onChanged();
      onUndone();
      return true;
    });
  return { undo, running };
}

/**
 * Saves a fix into the chosen draft (created first when it is new) and says
 * where it went. A model change goes to the draft's assistant to build, and
 * resolves null; any other is in the draft now, and resolves what was saved.
 */
export function useSaveFix({
  answerId,
  partId,
  partKind,
  onUndone,
}: {
  answerId: string;
  partId?: string | undefined;
  /** The corrected part's kind, so Open draft lands on its dataset page. */
  partKind?: string | undefined;
  onUndone: () => void;
}) {
  const router = useRouter();
  const inDraft = useTraceDraft();
  const openDraft = useOpenDraft();
  const { undo } = useUndoFix({ answerId, onUndone });
  return async ({
    draft,
    fix,
    cause,
  }: {
    draft: DraftChoice;
    fix: Fix;
    cause: Cause;
  }): Promise<StagedCorrection | null> => {
    const { draftId } = await resolveDraft(draft);
    const saved = await saveFixToDraft({ answerId, partId, fix, cause, draftId });
    const { draftName, revision, request } = saved;
    const beside = inDraft?.draftId === saved.draftId;
    announceDraftsChanged();
    // A request changes nothing yet: the draft's assistant builds it in a turn of its own.
    if (beside && !request) inDraft.onChanged();
    if (request && beside) {
      sendToChat({ message: request });
      toast.success(`Asked this draft's assistant in ${draftName}`);
      return null;
    }
    if (request) {
      storeChatHandoff({ draftId: saved.draftId, message: request, started: true });
      toast.success(`Ready in draft ${draftName}`, {
        description: "Open the draft and its assistant builds it.",
        action: {
          label: "Open draft",
          onClick: () => router.push(draftHrefFor(saved.draftId, fix)),
        },
      });
      return null;
    }
    toastSaved({
      draftName,
      fix,
      open: () => openDraft(saved.draftId, draftHrefFor(saved.draftId, fix, partKind)),
      undo: () =>
        void undo(saved).then((undone) => {
          if (undone) toast.success(`Taken back out of ${draftName}`);
        }),
    });
    return { draftId: saved.draftId, draftName, fix, revision };
  };
}

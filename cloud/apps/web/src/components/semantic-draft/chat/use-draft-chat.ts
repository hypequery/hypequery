"use client";
import type { Dispatch, SetStateAction } from "react";
import { useAssistantChat } from "@/components/assistant/use-assistant-chat";
import type { ApprovalMode } from "@/lib/assistant/changes";
import type { DraftState } from "@/lib/semantic-draft/draft-state";

export type { ChatEntry, TurnRecord, TurnStep } from "@/components/assistant/use-assistant-chat";

/** The member's stored chat in the selected draft; its edits land in the working copy. */
export function useDraftChat(
  {
    state,
    setState,
    busy,
    setBusy,
    readOnly,
    reload,
    runChecks,
    checked,
  }: {
    state: DraftState | null;
    setState: Dispatch<SetStateAction<DraftState | null>>;
    busy: boolean;
    setBusy: Dispatch<SetStateAction<boolean>>;
    readOnly: boolean;
    reload: () => Promise<void>;
    runChecks: () => Promise<unknown>;
    /** The last checks run, if any: shown until checks run again. */
    checked?: unknown;
  },
  options: { approval?: ApprovalMode } = {},
) {
  return useAssistantChat({
    draftId: state?.deploymentDraftId ?? null,
    busy,
    setBusy,
    readOnly,
    draft: state?.draft ?? null,
    approval: options.approval,
    onProfile: (profile, revision) =>
      setState((current) =>
        current ? { ...current, businessProfile: profile, revision } : current,
      ),
    onDraft: (contract, revision) =>
      setState((current) => (current ? { ...current, draft: contract, revision } : current)),
    // Fresh gates 1–3 and identity for what the assistant saved.
    afterTurn: async ({ changed, finished, aborted, recheck, staged }) => {
      if (aborted) return;
      if (changed) await reload();
      // Staged fixes aren't in the draft yet; checks run again once they're applied.
      // Not awaited: the checks show their own progress, and the chat frees up now.
      if (recheck && finished && !staged) void runChecks();
    },
    // Applied changes may fix (or break) checks the member already ran, e.g. a staged Fix with AI.
    afterDecision: async () => {
      await reload();
      if (checked) void runChecks();
    },
  });
}
export type DraftChat = ReturnType<typeof useDraftChat>;

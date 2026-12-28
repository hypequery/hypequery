"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { handOffToDraft, startDraftFromLive } from "@/components/semantic-draft/chat/start-draft";
import { requestJson, withJson } from "@/lib/client/fetch";
import { useAsyncAction } from "@/lib/client/use-async-action";

/**
 * Carries a change proposed on Production into a draft, whose chat sends it on
 * arrival: a new draft, or one that already exists.
 */
export function useDraftHandoff({
  threadId,
  onHandoff,
}: {
  threadId: string | null;
  /** The chat now names the draft it continued in. */
  onHandoff: () => void;
}) {
  const router = useRouter();
  const action = useAsyncAction({ fallback: "Could not start a draft." });
  // Held until the draft's page replaces this one, so a second click can't start another.
  const [leaving, setLeaving] = useState(false);

  const open = async (draftId: string, request: string, started: boolean) => {
    // The chat's draft tag in the sidebar; the draft opens with or without it.
    if (threadId)
      await requestJson(
        `/api/assistant/threads/${encodeURIComponent(threadId)}`,
        withJson("PATCH", { handoffDraftId: draftId }),
      ).catch(() => undefined);
    onHandoff();
    setLeaving(true);
    router.push(handOffToDraft(draftId, request, { started }));
  };

  return {
    starting: action.running || leaving,
    error: action.error,
    start: (request: string) =>
      action.run(async () => open(await startDraftFromLive(), request, true)),
    continueIn: (draftId: string, request: string) =>
      action.run(() => open(draftId, request, false)),
  };
}

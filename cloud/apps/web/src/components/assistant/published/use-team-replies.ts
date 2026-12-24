"use client";

import { useEffect, useState } from "react";
import { loadReplies } from "@/components/assistant/answer-readings";

const NONE: Readonly<Record<string, string>> = {};

/**
 * The team's replies on answers this member sent them, by answer id. Read when
 * the chat opens and again when `version` changes. Kept with the chat they
 * belong to, so another chat never shows them; a failed read keeps what it had.
 */
export function useTeamReplies(threadId: string | null, version: string) {
  const [loaded, setLoaded] = useState<{
    readonly thread: string;
    readonly replies: Readonly<Record<string, string>>;
  } | null>(null);
  useEffect(() => {
    if (!threadId) return;
    const controller = new AbortController();
    loadReplies(threadId, controller.signal).then(
      (replies) => {
        if (!controller.signal.aborted) setLoaded({ thread: threadId, replies });
      },
      () => undefined,
    );
    return () => controller.abort();
  }, [threadId, version]);
  return loaded && loaded.thread === threadId ? loaded.replies : NONE;
}

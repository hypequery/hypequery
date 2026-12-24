"use client";

import { useEffect, useEffectEvent, useRef, useState } from "react";
import type { DraftWorkingCopy } from "../use-draft-working-copy";
import { takeChatHandoff } from "./chat-handoff";
import { sendOrHold, type ChatInput } from "./send-or-hold";

/**
 * Sends a message handed to this draft from elsewhere (a change asked for on
 * Published) once the draft and its chat have loaded and the chat is showing.
 * Returns the draft's name when the message is what started it, for a notice.
 */
export function useChatHandoff(
  model: Pick<DraftWorkingCopy, "state" | "busy">,
  chat: ChatInput & { readonly loading: boolean },
  visible: boolean,
) {
  const [started, setStarted] = useState<string | null>(null);
  const taken = useRef(false);
  const ready = visible && model.state !== null && !model.busy && !chat.loading;
  const take = useEffectEvent(() => {
    const { deploymentDraftId, name } = model.state!;
    const handoff = takeChatHandoff(deploymentDraftId);
    if (!handoff) return;
    if (handoff.started) setStarted(name);
    sendOrHold(chat, handoff.message);
  });
  useEffect(() => {
    if (!ready || taken.current) return;
    taken.current = true;
    take();
  }, [ready]);
  return started;
}

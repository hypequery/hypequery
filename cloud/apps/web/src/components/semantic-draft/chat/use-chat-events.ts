"use client";
import { useEffect, useRef } from "react";
import {
  OPEN_DOCUMENT_EVENT,
  TELL_ASSISTANT_EVENT,
  type TellAssistantDetail,
} from "@/lib/semantic-draft/client/chat-events";
import type { DraftDocument } from "@/lib/semantic-draft/documents/document-writes";
import { sendOrHold, type ChatInput } from "./send-or-hold";

/**
 * Hears what the cards and documents beside the chat ask for: a message to
 * send to this chat ("Tell the assistant…", a one-click fix), and a document
 * to show. `onReveal` runs before a message is sent or held (see `sendOrHold`),
 * so a host that has the chat hidden (the Data Model on its own) can bring it into view.
 */
export function useChatEvents({
  chat,
  onOpenDocument,
  onReveal,
}: {
  chat: ChatInput;
  onOpenDocument?: (document: DraftDocument) => void;
  onReveal?: () => void;
}) {
  // Listeners stay put while the chat's callbacks change every render.
  const latest = useRef({ chat, onOpenDocument, onReveal });
  useEffect(() => {
    latest.current = { chat, onOpenDocument, onReveal };
  });
  useEffect(() => {
    const tell = (event: Event) => {
      const { message, displayText } = (event as CustomEvent<TellAssistantDetail>).detail;
      latest.current.onReveal?.();
      sendOrHold(latest.current.chat, message, displayText ? { displayText } : {});
    };
    const open = (event: Event) =>
      latest.current.onOpenDocument?.((event as CustomEvent<DraftDocument>).detail);
    window.addEventListener(TELL_ASSISTANT_EVENT, tell);
    window.addEventListener(OPEN_DOCUMENT_EVENT, open);
    return () => {
      window.removeEventListener(TELL_ASSISTANT_EVENT, tell);
      window.removeEventListener(OPEN_DOCUMENT_EVENT, open);
    };
  }, []);
}

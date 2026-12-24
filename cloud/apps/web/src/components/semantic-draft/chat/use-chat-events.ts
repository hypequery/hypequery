"use client";
import { useEffect, useRef } from "react";
import {
  OPEN_DOCUMENT_EVENT,
  TELL_ASSISTANT_EVENT,
  type TellAssistantDetail,
} from "@/lib/semantic-draft/client/chat-events";
import type { DraftDocument } from "@/lib/semantic-draft/documents/document-writes";

/**
 * Hears what the cards and documents beside the chat ask for: a message to
 * send to this chat ("Tell the assistant…", a one-click fix), and a document
 * to show. A message that can't be sent now (a turn is running, or the draft
 * is read-only) waits in the composer instead. `onReveal` runs first, so a
 * host that has the chat hidden (the Data Model on its own) can bring it into view.
 */
export function useChatEvents({
  send,
  setInput,
  readOnly,
  onOpenDocument,
  onReveal,
}: {
  send: (message: string, options: { displayText?: string }) => Promise<boolean>;
  setInput: (text: string) => void;
  readOnly: boolean;
  onOpenDocument?: (document: DraftDocument) => void;
  onReveal?: () => void;
}) {
  // Listeners stay put while the chat's callbacks change every render.
  const latest = useRef({ send, setInput, readOnly, onOpenDocument, onReveal });
  useEffect(() => {
    latest.current = { send, setInput, readOnly, onOpenDocument, onReveal };
  });
  useEffect(() => {
    const tell = (event: Event) => {
      const { message, displayText } = (event as CustomEvent<TellAssistantDetail>).detail;
      const current = latest.current;
      current.onReveal?.();
      if (current.readOnly) return current.setInput(message);
      void current.send(message, displayText ? { displayText } : {}).then((sent) => {
        if (!sent) latest.current.setInput(message);
      });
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

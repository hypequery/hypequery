// Window events between the draft chat and what sits beside it (documents,
// cards), so a finding or a held measure can steer this chat without props.

import type { DraftDocument } from "../documents/document-writes";

/** A request to show a document; a new object each time, so repeating it shows it again. */
export type DocumentRequest = { readonly document: DraftDocument };

/** Asks the draft workspace to show one document beside the chat. */
export const OPEN_DOCUMENT_EVENT = "hypequery:open-document";
export function openDocument(document: DraftDocument) {
  window.dispatchEvent(new CustomEvent(OPEN_DOCUMENT_EVENT, { detail: document }));
}

/** Asks the draft chat to send a member's message to the assistant. */
export const TELL_ASSISTANT_EVENT = "hypequery:tell-assistant";
export type TellAssistantDetail = {
  readonly message: string;
  /** What the member's message reads as in the chat, when shorter than the request. */
  readonly displayText?: string;
};
export function sendToChat(detail: TellAssistantDetail) {
  window.dispatchEvent(new CustomEvent(TELL_ASSISTANT_EVENT, { detail }));
}

/** The member's words, prefixed with what they refer to, as the assistant reads them. */
export function tellMessage(subject: string, text: string) {
  return `About ${subject}: ${text.trim()}`;
}
export function tellAssistant(subject: string, text: string) {
  sendToChat({ message: tellMessage(subject, text) });
}

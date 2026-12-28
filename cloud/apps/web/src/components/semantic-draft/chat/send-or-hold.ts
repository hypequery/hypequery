import type { DraftChat } from "./use-draft-chat";

export type ChatInput = Pick<DraftChat, "send" | "setInput" | "canSend">;

/**
 * Sends a message something other than the composer wrote. While none can be sent (a turn is
 * running, or the draft is read-only) it waits in the composer, after what is typed there.
 * The chat itself puts back a message whose turn failed, so nothing is done about that here.
 */
export function sendOrHold(
  chat: ChatInput,
  message: string,
  options: { displayText?: string } = {},
) {
  if (chat.canSend) void chat.send(message, options);
  else chat.setInput((typed) => (typed.trim() ? `${typed.trimEnd()}\n\n${message}` : message));
}

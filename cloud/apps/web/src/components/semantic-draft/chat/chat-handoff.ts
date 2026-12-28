/**
 * A message typed on Published that should run in a draft: Published chat
 * starts (or picks) the draft, navigates to it, and the draft chat sends the
 * message on arrival. Tab-local, read once, never sent anywhere else.
 */
const KEY = "hypequery:chat-handoff";

export type ChatHandoff = {
  readonly draftId: string;
  readonly message: string;
  readonly started: boolean;
};

export function storeChatHandoff(handoff: ChatHandoff) {
  try {
    window.sessionStorage.setItem(KEY, JSON.stringify(handoff));
  } catch {
    /* Without storage the person retypes the message in the draft. */
  }
}

/** The handoff for `draftId`, removed as it is read. Others are left for their draft. */
export function takeChatHandoff(draftId: string): ChatHandoff | null {
  try {
    const raw = window.sessionStorage.getItem(KEY);
    if (!raw) return null;
    const handoff = JSON.parse(raw) as Partial<ChatHandoff>;
    if (handoff.draftId !== draftId || typeof handoff.message !== "string") return null;
    window.sessionStorage.removeItem(KEY);
    return { draftId, message: handoff.message, started: handoff.started === true };
  } catch {
    return null;
  }
}

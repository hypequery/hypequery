/**
 * What the chat components render, whoever drives them: the app's assistant
 * chats and the embedded chat produce these same shapes from their own
 * transports, so the components never know which one they are in.
 */

import type { Answer, QueryFailure } from "../protocol";

/**
 * One thing the assistant did in a turn, e.g. "Updated measure revenue". A
 * query step names the answer card it made, and expands to show how it was
 * calculated; a failed query step says why, as the gateway did.
 */
export type TurnStep = {
  readonly label: string;
  readonly ok: boolean;
  readonly answerId?: string;
  readonly failure?: QueryFailure;
};

/** What the member or end user sees of one turn. Hosts extend it (`T`). */
export type ChatTurn = {
  readonly kind: "turn";
  readonly user: string;
  readonly replies: readonly string[];
  readonly steps: readonly TurnStep[];
  /** Answer cards, each placed after the reply it followed. */
  readonly answers?: readonly TurnAnswer[];
  /** Datasets the message pointed at with @mentions. */
  readonly mentions?: readonly string[];
  readonly at: string;
  /**
   * How a stored turn stands, for servers that run turns on their own: absent
   * once it finished; `in-progress` while it runs, so a reload shows it; one
   * that was stopped or couldn't finish keeps what it did.
   */
  readonly status?: "in-progress" | "stopped" | "failed";
  /** Why a `failed` turn ended, when the server said. */
  readonly error?: string;
};

/**
 * An answer card in a turn: after `afterReply` of the turn's replies (0:
 * before the first). Turns stored before cards had a place leave it out, and
 * show the card after the last reply.
 */
export type TurnAnswer = Answer & { readonly afterReply?: number };

/**
 * A host's actions on an answer card: given the answer as the card shows it
 * now, and `replace` to show another (e.g. the same answer as a pie, or with
 * a filter), which the card keeps until it is reloaded.
 */
export type AnswerActions = (
  answer: TurnAnswer,
  replace: (next: Answer) => void,
) => import("react").ReactNode;

/** Where older messages were summarized for the model; the person still sees them. */
export type ChatCompaction = {
  readonly kind: "compaction";
  readonly auto: boolean;
  readonly at: string;
};

/** The turn in progress, until the stored one replaces it. */
export type PendingTurn<T extends ChatTurn = ChatTurn> = T & { readonly pending: true };

export type ChatEntry<T extends ChatTurn = ChatTurn> = T | ChatCompaction | PendingTurn<T>;

/** A message sent while a reply was running; it goes once the chat is free. */
export type QueuedMessage = {
  readonly id: number;
  readonly text: string;
  readonly mentions: readonly string[];
};

/**
 * Where the chat's turn stands. The hook owns it, and everything about a
 * running turn derives from it (`running`, `canStop`, `canSend`):
 *
 *   idle ──send──▶ sending ──▶ idle
 *                     └─(the server kept it running)─▶ rejoining | following
 *   idle ──load finds a turn running──▶ rejoining ──(can't, or dropped)──▶ following
 *   rejoining | following ──(it ended on the server)──▶ idle
 */
export type ChatTurnStatus =
  /** No turn is running. */
  | "idle"
  /** This page sent a turn and streams its reply. */
  | "sending"
  /** A turn running on the server that this page didn't stream, replayed live (`resume`). */
  | "rejoining"
  /** Such a turn followed through its stored checkpoints, by polling `load`. */
  | "following";

/**
 * The headless state a chat hook hands the components: the conversation, the
 * reply streaming in, the composer's text and the queue.
 */
export interface ChatView<T extends ChatTurn = ChatTurn> {
  readonly threadId: string | null;
  readonly entries: readonly ChatEntry<T>[];
  /** The reply as it streams, before the stored turn replaces it. */
  readonly streaming: string | null;
  /** What the assistant is doing now, e.g. "Thinking" or "Running a query". */
  readonly activity: string | null;
  readonly loading: boolean;
  readonly loadError: string | null;
  /** Loads the chat again after a failed load. */
  readonly retryLoad?: () => void;
  readonly chatError: string | null;
  readonly chatNotice: string | null;
  /**
   * Where the turn stands: idle, or a
   * turn sent from here, rejoined live, or followed after a reload.
   */
  readonly status: ChatTurnStatus;
  /** A turn is running, however this page learned of it: Stop shows, and sending queues. */
  readonly running: boolean;
  /** Stop would reach the turn now (a new chat's waits for its id). */
  readonly canStop: boolean;
  /** Nothing holds the chat: a message would go now rather than queue. */
  readonly canSend: boolean;
  readonly input: string;
  readonly setInput: (value: string) => void;
  readonly send: (
    message?: string,
    options?: { readonly mentions?: readonly string[]; readonly displayText?: string },
  ) => Promise<boolean>;
  readonly queued: readonly QueuedMessage[];
  /** A failed or stopped turn holds the queue until the next send. */
  readonly queueHeld: boolean;
  readonly enqueue: (message: string, mentions?: readonly string[]) => boolean;
  readonly unqueue: (id: number) => void;
  readonly stop: () => void;
}

import type { Answer, QueryFailure, TurnEndReason } from "../protocol";
import type { ChatEntry, ChatTurn, PendingTurn } from "./types";

/**
 * The shapes `useChatThread` works with, and the pure helpers it builds on:
 * what a transport loads and streams, what a host may do mid-turn, and how a
 * turn ended. The types are public (`ui/index.ts`); the helpers are the hook's.
 */

/** A stored thread as a transport loads it. Hosts may add fields (`V`). */
export type ChatThreadView<T extends ChatTurn = ChatTurn> = {
  readonly id: string;
  readonly title: string;
  readonly entries: readonly ChatEntry<T>[];
  /** A turn is running on the server (its entry is last); the hook follows it to the end. */
  readonly running?: boolean;
};

/** How often a chat checks on a turn still running on the server, e.g. after a reload. */
export const FOLLOW_INTERVAL_MS = 2_000;

/**
 * What every transport streams for a turn. `done` carries the stored turn
 * when the server returns one; without it the hook keeps what streamed.
 */
export type ChatStreamEvent<T extends ChatTurn = ChatTurn> =
  /** The thread the turn is in: a new chat gets its id here. */
  | { readonly type: "thread"; readonly id: string; readonly title: string }
  | { readonly type: "text"; readonly delta: string }
  /** What the assistant is doing while no text streams, e.g. "Thinking". */
  | { readonly type: "activity"; readonly label: string }
  | {
      readonly type: "step";
      readonly label: string;
      readonly ok: boolean;
      /** The answer card the step made. */
      readonly answerId?: string;
      /** Why a failed query step failed. */
      readonly failure?: QueryFailure;
    }
  /** An answer card: a query and a chart; its numbers come from running the query. */
  | ({ readonly type: "answer" } & Answer)
  /** Informational; the turn still completes with `done`. */
  | { readonly type: "notice"; readonly message: string }
  | { readonly type: "error"; readonly message: string }
  | { readonly type: "done"; readonly entry?: T }
  /** The last event, from servers that say how the turn ended; others just close the stream. */
  | { readonly type: "end"; readonly reason: TurnEndReason };

export type ChatSendRequest = {
  /** Null for a new chat; the transport creates it and reports it with `thread`. */
  readonly threadId: string | null;
  readonly text: string;
  readonly displayText?: string;
  readonly mentions: readonly string[];
};

/**
 * Where a chat's turns go: the app's assistant API with the member's session,
 * or the embed API with an end user's token. Which tools the model may call
 * is the server's decision for that surface, never the transport's.
 */
export interface ChatTransport<
  T extends ChatTurn = ChatTurn,
  V extends ChatThreadView<T> = ChatThreadView<T>,
  E extends { readonly type: string } = never,
> {
  /** Opens the stored thread; null when there is none (yet), e.g. a deleted one. */
  readonly load?: (signal: AbortSignal) => Promise<V | null>;
  readonly send: (
    request: ChatSendRequest,
    signal: AbortSignal,
  ) => AsyncIterable<ChatStreamEvent<T> | E>;
  /**
   * Stops the turn on the server, for servers that run turns on their own
   * (with `load` showing them). Without it, Stop only closes the stream.
   */
  readonly stop?: (threadId: string | null) => Promise<void>;
  /**
   * Rejoins a turn still running on the server: its events from the start,
   * then live, or null when it can't be rejoined (the hook then polls `load`).
   */
  readonly resume?: (
    threadId: string,
    signal: AbortSignal,
  ) => Promise<AsyncIterable<ChatStreamEvent<T> | E> | null>;
}

/** What a host event handler may change on the turn in progress. */
export type ChatTurnControls<T extends ChatTurn> = {
  readonly updatePending: (change: (turn: PendingTurn<T>) => PendingTurn<T>) => void;
  readonly setEntries: (
    change: (entries: readonly ChatEntry<T>[]) => readonly ChatEntry<T>[],
  ) => void;
};

/** How a turn ended: stored without an error, stored or dropped after one, or stopped. */
export type ChatTurnEnd = "finished" | "failed" | "stopped";

export type ChatTurnOutcome = {
  readonly ended: ChatTurnEnd;
  /** The server stored the turn, and it did not end in an error (`ended` is "finished"). */
  readonly finished: boolean;
  /** The server stored the turn, even if it then reported an error. */
  readonly stored: boolean;
  /** This page stopped the stream, with Stop or by going away. */
  readonly aborted: boolean;
  /**
   * The host's own events for this turn weren't seen here (it was rejoined
   * or followed): reload whatever the turn may have changed.
   */
  readonly reload: boolean;
  /** The thread the turn is in, once it has an id. */
  readonly threadId: string | null;
  readonly title: string | null;
};

export type UseChatThreadOptions<
  T extends ChatTurn,
  V extends ChatThreadView<T>,
  E extends { readonly type: string },
> = {
  readonly transport: ChatTransport<T, V, E>;
  /** Which stored thread to load; a change reloads it. Null: nothing to load. */
  readonly loadKey: string | null;
  /**
   * The stored thread for `loadKey` as the page already loaded it (null: none
   * stored yet), shown at once instead of loading it. A thread with a turn
   * still running loads as usual, so the hook can rejoin it.
   */
  readonly initialView?: V | null;
  /** The thread this mounted to open, if any. */
  readonly threadId?: string | null;
  readonly readOnly?: boolean;
  /** Something else holds sending, e.g. applying a change set. */
  readonly held?: boolean;
  /**
   * A busy flag shared with other work on the chat: while it is set (by that
   * work) the chat doesn't send, and the hook sets it while a turn runs.
   */
  readonly busy?: boolean;
  readonly setBusy?: (busy: boolean) => void;
  readonly onLoaded?: (view: V | null) => void;
  /** Events the hook doesn't know, e.g. the app's draft and change-set events. */
  readonly onEvent?: (event: E, controls: ChatTurnControls<T>) => void;
  /** A turn started: sent from here, or found running on the server. */
  readonly onTurnStart?: () => void;
  /** Once per turn, however it ended. */
  readonly afterTurn?: (outcome: ChatTurnOutcome) => Promise<void> | void;
  /** A new chat got its id (its first turn created it). */
  readonly onThread?: (id: string, title: string) => void;
};

/** A pending turn as a stored one: the same turn without its `pending` mark. */
export function settled<T extends ChatTurn>(turn: PendingTurn<T>): T {
  const stored: Record<string, unknown> = { ...turn };
  delete stored.pending;
  return stored as T;
}

/** A view with its running turn shown in progress. */
export function withPending<T extends ChatTurn, V extends ChatThreadView<T>>(view: V): V {
  return {
    ...view,
    entries: view.entries.map((entry, index, all) =>
      index === all.length - 1 && entry.kind === "turn"
        ? ({ ...entry, pending: true } as unknown as ChatEntry<T>)
        : entry,
    ),
  };
}

/** How the server says a turn it ran ended: its last entry's status. */
export function endedIn(view: ChatThreadView | null): ChatTurnEnd {
  if (!view) return "failed";
  const last = view.entries.at(-1);
  if (last?.kind === "turn" && last.status === "stopped") return "stopped";
  if (last?.kind === "turn" && last.status === "failed") return "failed";
  return "finished";
}

/** One running turn: its thread and how many entries it follows. */
export const turnKey = (view: ChatThreadView) => `${view.id}:${view.entries.length}`;

/** The events the hook plays itself; anything else is the host's (`onEvent`). */
export const KNOWN = new Set([
  "thread",
  "text",
  "activity",
  "step",
  "answer",
  "notice",
  "error",
  "done",
  "end",
]);

/** What a stream said of how its turn went. */
export type Played = {
  /** `done` came: the turn is stored and shown. */
  readonly finished: boolean;
  readonly failure: string | null;
  /** `end` came, with this reason; null when the stream closed without saying. */
  readonly ended: TurnEndReason | null;
};

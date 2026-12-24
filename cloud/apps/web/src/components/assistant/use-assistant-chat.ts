"use client";
import { useRef, useState, type Dispatch, type SetStateAction } from "react";
import type { ProtocolDeploymentContractAnyVersion } from "@hypequery/protocol";
import {
  useChatThread,
  type ChatEntry as SharedChatEntry,
  type ChatStreamEvent,
  type ChatTransport,
  type ChatView,
  type PendingTurn as SharedPendingTurn,
  type QueuedMessage,
} from "@hypequery/embed/internal/ui";
import type { Answer } from "@/lib/analyses/run-query";
import type { AskedQuestion } from "@/lib/chat/questions";
import type { DashboardChange } from "@/lib/dashboards/assistant";
import type { ThreadEntry, ThreadTurn, TurnStep } from "@/lib/assistant/threads";
import { AUTO_COMPACT_TOKENS, CONTEXT_WINDOW } from "@/lib/assistant/limits";
import type { ThreadView } from "@/lib/assistant/mode";
import type { BusinessProfile } from "@/lib/semantic-draft/draft/business-profile";
import type { ApprovalMode } from "@/lib/assistant/changes";
import { ndjsonLines } from "@/lib/chat/transport";
import { draftFetch, errorOf } from "@/lib/semantic-draft/client/fetch";
import type { Draft } from "@/lib/semantic-draft/draft-state";

export type { TurnStep };
export type ChatContext = ThreadView["context"];
/**
 * What a failed auto-apply turn had already written to the draft: the turn
 * isn't stored, but its card stays so the changes can be undone.
 */
export type TurnRecord = {
  readonly steps: readonly TurnStep[];
  /** The working copy when the turn started; its change set is measured from here. */
  readonly before: Draft | null;
  /** The working copy after the turn's last change, or null when it changed nothing. */
  readonly after: Draft | null;
  /** The reply failed after changing the draft; the changes stay. */
  readonly failed?: boolean;
};
/** A turn being streamed: shown at the end until the server stores it. */
export type PendingTurn = SharedPendingTurn<ThreadTurn>;
export type ChatEntry = SharedChatEntry<ThreadTurn>;

/** A step of an earlier answer a message flags as wrong. */
export type FlagRequest = {
  readonly answerId: string;
  readonly partId?: string;
  readonly reason?: string;
};

/** What the chat route streams: the shared events, an answer nested, and the app's own. */
type ServerEvent =
  | Exclude<ChatStreamEvent<ThreadTurn>, { readonly type: "answer" }>
  | { readonly type: "answer"; readonly answer: Answer }
  | CloudEvent;

/** What only the app's assistant chats stream, besides the shared events. */
type CloudEvent =
  | { readonly type: "usage"; readonly contextTokens: number }
  | { readonly type: "compacted"; readonly contextTokens: number }
  | { readonly type: "proposal"; readonly request: string }
  | { readonly type: "questions"; readonly questions: readonly AskedQuestion[] }
  | { readonly type: "profile"; readonly profile: BusinessProfile; readonly revision: number }
  | { readonly type: "staged"; readonly contract: ProtocolDeploymentContractAnyVersion }
  | {
      readonly type: "draft";
      readonly contract: ProtocolDeploymentContractAnyVersion;
      readonly revision: number;
    }
  | { readonly type: "dashboard"; readonly change: DashboardChange }
  | { readonly type: "confirmed"; readonly measures: readonly string[] }
  | { readonly type: "queries-unavailable" }
  | { readonly type: "record"; readonly id: string }
  | { readonly type: "diagnosis"; readonly answerId: string; readonly recordId: string };

/** The chat route's NDJSON events, with each nested answer card flattened for the shared hook. */
async function* serverEvents(body: ReadableStream<Uint8Array>) {
  for await (const event of ndjsonLines<ServerEvent>(body)) {
    yield event.type === "answer" ? { type: "answer" as const, ...event.answer } : event;
  }
}

const EMPTY_CONTEXT: ChatContext = {
  tokens: 0,
  window: CONTEXT_WINDOW,
  autoCompactAt: AUTO_COMPACT_TOKENS,
  compactions: 0,
  canCompact: false,
};

/**
 * A stored assistant chat: a member's chat in a draft (`draftId`), or a
 * Published chat (`threadId`, or a new one on first send). The server keeps
 * the transcript; the shared thread hook (packages/embed) shows it and
 * streams each turn, and this adds the draft's change sets and compaction.
 */
export function useAssistantChat({
  draftId,
  threadId: requestedThreadId = null,
  busy,
  setBusy,
  readOnly,
  draft = null,
  approval = "ask",
  onDraft,
  onProfile,
  afterTurn,
  afterDecision,
  onThread,
  openDashboard,
  onDashboard,
  onDiagnosis,
}: {
  draftId: string | null;
  threadId?: string | null;
  busy: boolean;
  setBusy: Dispatch<SetStateAction<boolean>>;
  readOnly: boolean;
  draft?: Draft | null;
  /** Draft chats: whether edits wait for the member's approval. */
  approval?: ApprovalMode;
  onDraft?: (contract: ProtocolDeploymentContractAnyVersion, revision: number) => void;
  onProfile?: (profile: BusinessProfile, revision: number) => void;
  /** After every turn, e.g. to reload the draft the assistant changed. */
  afterTurn?: (outcome: {
    changed: boolean;
    finished: boolean;
    aborted: boolean;
    recheck: boolean;
    /** The turn proposed changes that wait for approval. */
    staged: boolean;
  }) => Promise<void>;
  /** After a change set was applied, e.g. to reload the draft and its checks. */
  afterDecision?: () => Promise<void>;
  /** A new Published chat got its id, or a turn finished in one. */
  onThread?: (id: string, title: string) => void;
  /**
   * Published chats: the dashboard open beside the chat when a message is
   * sent, which a change applies to by default. Read at send time.
   */
  openDashboard?: () => string | null;
  /** The assistant created, changed or opened a dashboard. */
  onDashboard?: (change: DashboardChange) => void;
  /** A flagged answer was diagnosed: its trace has a fix to show. */
  onDiagnosis?: (answerId: string) => void;
}) {
  // The chat this mounted to open; opening another chat remounts.
  const [openThreadId] = useState(requestedThreadId);
  const [context, setContext] = useState<ChatContext>(EMPTY_CONTEXT);
  /** The entry whose change set is being applied or rejected. */
  const [deciding, setDeciding] = useState<number | null>(null);
  const [compacting, setCompacting] = useState(false);
  const [orphans, setOrphans] = useState<readonly TurnRecord[]>([]);
  // The last turn couldn't reach the query service; the next turn tries again.
  const [queriesDown, setQueriesDown] = useState(false);
  // What the turn in progress did, for afterTurn and a failed turn's card.
  const flag = useRef<FlagRequest | null>(null);
  const turn = useRef({
    record: { steps: [], before: null, after: null } as TurnRecord,
    changed: false,
    staged: false,
    recheck: false,
  });

  const transport: ChatTransport<ThreadTurn, ThreadView, CloudEvent> = {
    load: async (signal) => {
      const url = openThreadId
        ? `/api/assistant/threads/${encodeURIComponent(openThreadId)}`
        : "/api/assistant/threads";
      const response = await draftFetch(draftId, url, { signal });
      // A deleted or expired chat: the next message starts a new one instead of failing.
      if (response.status === 404) return null;
      if (!response.ok) throw new Error(await errorOf(response, "Could not load this chat."));
      return ((await response.json()) as { thread: ThreadView | null }).thread;
    },
    async *send(request, signal) {
      const response = await draftFetch(draftId, "/api/semantic-draft/chat", {
        method: "POST",
        json: {
          message: request.text,
          ...(request.displayText ? { displayText: request.displayText } : {}),
          ...(!draftId && request.threadId ? { threadId: request.threadId } : {}),
          ...(() => {
            const dashboardId = draftId ? null : (openDashboard?.() ?? null);
            return dashboardId ? { dashboardId } : {};
          })(),
          ...(draftId ? { approval } : {}),
          ...(request.mentions.length ? { mentions: request.mentions } : {}),
          // A step of an earlier answer flagged with this message, read at send time.
          ...(flag.current ? { flag: flag.current } : {}),
        },
        signal,
      });
      if (!response.ok || !response.body)
        throw new Error(await errorOf(response, "The assistant is unavailable."));
      yield* serverEvents(response.body);
    },
    // A turn still running after a reload: its events from the start, then live (with Redis).
    resume: async (threadId, signal) => {
      const query = draftId ? "" : `?threadId=${encodeURIComponent(threadId)}`;
      const response = await draftFetch(draftId, `/api/semantic-draft/chat${query}`, { signal });
      const body = response.status === 200 ? response.body : null;
      return body ? serverEvents(body) : null;
    },
    // Turns run on the server whatever the connection does, so Stop asks it to stop.
    stop: async (threadId) => {
      const query = !draftId && threadId ? `?threadId=${encodeURIComponent(threadId)}` : "";
      await draftFetch(draftId, `/api/semantic-draft/chat${query}`, { method: "DELETE" });
    },
  };

  const thread = useChatThread<ThreadTurn, ThreadView, CloudEvent>({
    transport,
    // Which stored chat to open: a draft's own chat, or a Published one.
    loadKey: draftId ?? openThreadId,
    threadId: openThreadId,
    readOnly,
    held: compacting || deciding !== null,
    busy,
    setBusy,
    onLoaded: (view) => setContext(view?.context ?? EMPTY_CONTEXT),
    // Only Published chats are listed; a draft's chat belongs to the draft.
    ...(draftId || !onThread ? {} : { onThread }),
    onTurnStart: () => {
      setQueriesDown(false);
      turn.current = {
        record: { steps: [], before: draft, after: null },
        changed: false,
        staged: false,
        recheck: turn.current.recheck,
      };
    },
    onEvent: (event, { updatePending, setEntries }) => {
      if (event.type === "usage") {
        setContext((current) => ({ ...current, tokens: event.contextTokens, canCompact: true }));
      } else if (event.type === "compacted") {
        // The summary goes before this turn, which moves down one place.
        const marker: ThreadEntry = {
          kind: "compaction",
          auto: true,
          at: new Date().toISOString(),
        };
        setEntries((current) => [...current.slice(0, -1), marker, current.at(-1)!]);
        setContext((current) => ({
          ...current,
          tokens: event.contextTokens,
          compactions: current.compactions + 1,
        }));
      } else if (event.type === "proposal") {
        const proposal = event.request;
        updatePending((pending) => ({ ...pending, proposal }));
      } else if (event.type === "questions") {
        const questions = event.questions;
        updatePending((pending) => ({ ...pending, questions }));
      } else if (event.type === "dashboard") {
        const change = event.change;
        // Opening one (open_analysis) changed nothing, so it has no change card.
        if (change.action !== "opened")
          updatePending((pending) => ({
            ...pending,
            dashboards: [...(pending.dashboards ?? []), change],
          }));
        onDashboard?.(change);
      } else if (event.type === "profile") onProfile?.(event.profile, event.revision);
      else if (event.type === "staged") turn.current.staged = true;
      else if (event.type === "queries-unavailable") setQueriesDown(true);
      else if (event.type === "diagnosis") onDiagnosis?.(event.answerId);
      // Confirmations change what's held and reviewed: reload the draft after the turn.
      else if (event.type === "confirmed") turn.current.changed = true;
      else if (event.type === "draft") {
        turn.current.changed = true;
        turn.current.record = { ...turn.current.record, after: event.contract };
        onDraft?.(event.contract, event.revision);
      }
    },
    afterTurn: async ({ finished, stored, aborted, reload, threadId, title }) => {
      const { record, changed, staged, recheck } = turn.current;
      turn.current.recheck = false;
      // A turn that wasn't stored keeps the changes it saved, so its card stays too;
      // a stored one shows them on its own card.
      if (!stored && changed) setOrphans((current) => [...current, { ...record, failed: true }]);
      try {
        // A rejoined or followed turn's draft events weren't seen here: reload what it may
        // have changed, as after a turn that said it did.
        await afterTurn?.({ changed: changed || reload, finished, aborted, recheck, staged });
      } finally {
        // The Chats sidebar re-sorts by the turn just stored.
        if (stored && !draftId && threadId) onThread?.(threadId, title ?? "");
      }
    },
  });

  const show = (view: ThreadView | null) => {
    thread.replaceThread(view);
    setContext(view?.context ?? EMPTY_CONTEXT);
  };

  const send = async (
    message?: string,
    options: {
      recheck?: boolean;
      displayText?: string;
      mentions?: readonly string[];
      /** Published chats: the step of an earlier answer this message flags. */
      flag?: FlagRequest;
    } = {},
  ) => {
    const { recheck = false, flag: flagged, ...rest } = options;
    turn.current.recheck = recheck;
    flag.current = flagged ?? null;
    try {
      return await thread.send(message, rest);
    } finally {
      // A send refused before it started leaves no flag for the next turn.
      turn.current.recheck = false;
      flag.current = null;
    }
  };

  /**
   * POSTs an action on the open chat that answers with the updated chat, shows
   * it, then runs `then`. False (with the error shown) when any of it failed.
   */
  const threadAction = async (
    threadId: string,
    action: "compact" | "changes",
    body: object | undefined,
    fallback: string,
    then?: () => Promise<void>,
  ) => {
    thread.setChatError(null);
    try {
      const response = await fetch(
        `/api/assistant/threads/${encodeURIComponent(threadId)}/${action}`,
        body
          ? {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify(body),
            }
          : { method: "POST" },
      );
      if (!response.ok) throw new Error(await errorOf(response, fallback));
      show(((await response.json()) as { thread: ThreadView }).thread);
      await then?.();
      return true;
    } catch (error) {
      thread.setChatError(error instanceof Error ? error.message : fallback);
      return false;
    }
  };

  /** Summarizes the conversation for the model now; every message stays visible. */
  const compact = async () => {
    if (!thread.threadId || busy || compacting || !context.canCompact) return;
    setCompacting(true);
    try {
      await threadAction(thread.threadId, "compact", undefined, "Could not compact this chat.");
    } finally {
      setCompacting(false);
    }
  };

  /**
   * Applies a proposed change set, minus the rows the member rejected (and
   * with their inline edits in `after`), or rejects it. The assistant hears
   * the decision with the next message.
   */
  const decide = async (
    index: number,
    decision: {
      action: "apply" | "reject";
      reject?: readonly string[];
      after?: ProtocolDeploymentContractAnyVersion;
    },
  ) => {
    if (!thread.threadId || busy || deciding !== null) return false;
    setDeciding(index);
    try {
      return await threadAction(
        thread.threadId,
        "changes",
        { entry: index, ...decision },
        "Could not apply these changes.",
        decision.action === "apply" ? afterDecision : undefined,
      );
    } finally {
      setDeciding(null);
    }
  };

  const chat = {
    ...thread,
    context,
    orphans,
    deciding,
    decide,
    compacting,
    compact,
    send,
    queriesDown,
  };
  // The shared chat components (packages/embed) render this through ChatView.
  return chat satisfies ChatView<ThreadTurn>;
}
export type AssistantChat = ReturnType<typeof useAssistantChat>;

export type { QueuedMessage };

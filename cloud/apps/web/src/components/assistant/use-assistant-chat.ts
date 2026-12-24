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
import { errorMessage } from "@/lib/client/error-message";
import { draftFetch, draftJson, errorOf } from "@/lib/semantic-draft/client/fetch";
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

/** What a message asks of its turn besides an answer. */
type TurnRequest = {
  /** Run the draft's checks once it is done. */
  readonly recheck?: boolean;
  /** Published chats: the step of an earlier answer this message flags. */
  readonly flag?: FlagRequest | undefined;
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
  /** The stored chat is being read again after something else changed it. */
  const [refreshing, setRefreshing] = useState(false);
  const [orphans, setOrphans] = useState<readonly TurnRecord[]>([]);
  // The last turn couldn't reach the query service; the next turn tries again.
  const [queriesDown, setQueriesDown] = useState(false);
  // What the message being sent asks of its turn. The turn takes it when it starts, so a
  // send refused while another turn runs changes nothing about that one.
  const next = useRef<TurnRequest>({});
  // Whether a turn runs now, and whether the stored chat changed elsewhere while it did.
  const turnRunning = useRef(false);
  const refreshAfterTurn = useRef(false);
  /** The refresh in progress: a newer one replaces it, and a decision waits for it. */
  const latestRefresh = useRef<{ controller: AbortController; done: Promise<void> } | null>(null);
  // What the turn in progress was asked and did, for afterTurn and a failed turn's card.
  const turn = useRef({
    record: { steps: [], before: null, after: null } as TurnRecord,
    changed: false,
    staged: false,
    request: {} as TurnRequest,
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
      const dashboardId = draftId ? null : openDashboard?.();
      const { flag } = turn.current.request;
      const response = await draftFetch(draftId, "/api/semantic-draft/chat", {
        method: "POST",
        json: {
          message: request.text,
          ...(request.displayText ? { displayText: request.displayText } : {}),
          ...(!draftId && request.threadId ? { threadId: request.threadId } : {}),
          ...(dashboardId ? { dashboardId } : {}),
          ...(draftId ? { approval } : {}),
          ...(request.mentions.length ? { mentions: request.mentions } : {}),
          ...(flag ? { flag } : {}),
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
    held: compacting || refreshing || deciding !== null,
    busy,
    setBusy,
    onLoaded: (view) => setContext(view?.context ?? EMPTY_CONTEXT),
    // Only Published chats are listed; a draft's chat belongs to the draft.
    ...(draftId || !onThread ? {} : { onThread }),
    onTurnStart: () => {
      turnRunning.current = true;
      setQueriesDown(false);
      turn.current = {
        record: { steps: [], before: draft, after: null },
        changed: false,
        staged: false,
        request: next.current,
      };
    },
    onEvent: (event, { updatePending, setEntries }) => {
      switch (event.type) {
        case "usage":
          setContext((current) => ({ ...current, tokens: event.contextTokens, canCompact: true }));
          break;
        case "compacted": {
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
          break;
        }
        case "proposal":
          updatePending((pending) => ({ ...pending, proposal: event.request }));
          break;
        case "questions":
          updatePending((pending) => ({ ...pending, questions: event.questions }));
          break;
        case "dashboard":
          // Opening one (open_analysis) changed nothing, so it has no change card.
          if (event.change.action !== "opened")
            updatePending((pending) => ({
              ...pending,
              dashboards: [...(pending.dashboards ?? []), event.change],
            }));
          onDashboard?.(event.change);
          break;
        case "profile":
          onProfile?.(event.profile, event.revision);
          break;
        case "staged":
          turn.current.staged = true;
          break;
        case "queries-unavailable":
          setQueriesDown(true);
          break;
        case "diagnosis":
          onDiagnosis?.(event.answerId);
          break;
        case "confirmed":
          // Confirmations change what's held and reviewed: reload the draft after the turn.
          turn.current.changed = true;
          break;
        case "draft":
          turn.current.changed = true;
          turn.current.record = { ...turn.current.record, after: event.contract };
          onDraft?.(event.contract, event.revision);
          break;
      }
    },
    afterTurn: async ({ finished, stored, aborted, reload, threadId, title }) => {
      const { record, changed, staged, request } = turn.current;
      const recheck = request.recheck ?? false;
      // A turn that wasn't stored keeps the changes it saved, so its card stays too;
      // a stored one shows them on its own card.
      if (!stored && changed) setOrphans((current) => [...current, { ...record, failed: true }]);
      try {
        // A rejoined or followed turn's draft events weren't seen here: reload what it may
        // have changed, as after a turn that said it did.
        await afterTurn?.({ changed: changed || reload, finished, aborted, recheck, staged });
      } finally {
        turnRunning.current = false;
        // The Chats sidebar re-sorts by the turn just stored.
        if (stored && !draftId && threadId) onThread?.(threadId, title ?? "");
        if (refreshAfterTurn.current) await refresh();
      }
    },
  });

  const show = (view: ThreadView | null) => {
    thread.replaceThread(view);
    setContext(view?.context ?? EMPTY_CONTEXT);
  };

  /**
   * Shows the chat as the server holds it, after something other than a turn added to it (a
   * correction saved from a trace). A change set is decided by its place in the stored chat,
   * so the entries here must line up with it. Waits for a running turn to end. Messages sent
   * meanwhile are queued, and only the newest refresh shows, so an older answer never undoes it.
   */
  const refresh = async () => {
    refreshAfterTurn.current = turnRunning.current;
    if (turnRunning.current) return;
    latestRefresh.current?.controller.abort();
    const controller = new AbortController();
    const read = async () => {
      setRefreshing(true);
      try {
        const view = await transport.load!(controller.signal);
        if (!controller.signal.aborted) show(view);
      } catch (error) {
        if (!controller.signal.aborted)
          thread.setChatError(errorMessage(error, "Could not refresh this chat."));
      } finally {
        if (!controller.signal.aborted) {
          latestRefresh.current = null;
          setRefreshing(false);
        }
      }
    };
    const done = read();
    latestRefresh.current = { controller, done };
    await done;
  };

  const send = (
    message?: string,
    {
      recheck,
      flag,
      ...options
    }: TurnRequest & { displayText?: string; mentions?: readonly string[] } = {},
  ) => {
    next.current = { recheck, flag };
    // The turn starts, and takes `next`, before this returns; a refused send never does.
    const sent = thread.send(message, options);
    next.current = {};
    return sent;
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
      const updated = await draftJson<{ thread: ThreadView }>(
        `/api/assistant/threads/${encodeURIComponent(threadId)}/${action}`,
        { method: "POST", json: body, fallback },
      );
      show(updated.thread);
      await then?.();
      return true;
    } catch (error) {
      thread.setChatError(errorMessage(error, fallback));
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
      // Its answer must not land after the decision's and show the change set as undecided.
      await latestRefresh.current?.done;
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
    refreshing,
    refresh,
    send,
    queriesDown,
  };
  // The shared chat components (packages/embed) render this through ChatView.
  return chat satisfies ChatView<ThreadTurn>;
}
export type AssistantChat = ReturnType<typeof useAssistantChat>;

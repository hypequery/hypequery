import { useCallback, useEffect, useRef, useState } from "react";
import { useEmbed } from "./context";

export { useEmbedCatalog } from "./context";
import {
  EMBED_USAGE_LIMIT_CODE,
  EmbedRequestError,
  type Dashboard,
  type DashboardChange,
  type DashboardDocument,
  type DashboardSummary,
  type EmbedUsageLimit,
  type ThreadItem,
  type ThreadSummary,
  type TurnEvent,
} from "./protocol";
import type { ChatTurn, TurnAnswer } from "./ui/types";
import type { ChatStreamEvent, ChatThreadView, ChatTransport } from "./ui/chat-thread-model";
import { useChatThread } from "./ui/use-chat-thread";

export { useAnswerData } from "./ui/answer-card";

/**
 * The end user's threads, newest first, with `reload` and `remove`.
 * `retentionDays` is how long an unused one is kept; null until they load.
 */
export function useThreads() {
  const { client } = useEmbed();
  const [threads, setThreads] = useState<readonly ThreadSummary[] | null>(null);
  const [retentionDays, setRetentionDays] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const reload = useCallback(() => {
    client.threadList().then(
      (loaded) => {
        setThreads(loaded.threads);
        setRetentionDays(loaded.retentionDays);
        setError(null);
      },
      (cause: unknown) => setError((cause as Error).message),
    );
  }, [client]);
  useEffect(reload, [reload]);
  /** Deletes a thread; rejects (with a message to show) if the server refuses. */
  const remove = useCallback(
    async (threadId: string) => {
      await client.deleteThread(threadId);
      setThreads((current) => current?.filter((thread) => thread.id !== threadId) ?? null);
    },
    [client],
  );
  return { threads, retentionDays, error, reload, remove };
}

/**
 * The open thread and the thread list, kept in step, so a host can place
 * `<ThreadList>` and `<EmbedChat>` anywhere in its own layout (a sidebar, a
 * drawer, another route) instead of using `<EmbedWorkspace>`. Call it in a
 * component above both and spread its props:
 *
 * ```tsx
 * const threads = useChatThreads();
 * <ThreadList {...threads.listProps} />
 * <EmbedChat key={threads.chatKey} {...threads.chatProps} />
 * ```
 *
 * Picking a thread remounts the chat (`chatKey` changes). A new chat that
 * gets its id mid-reply keeps streaming: `activeId` moves, the chat doesn't
 * remount, and the list reloads to show it. `<EmbedWorkspace>` uses this too.
 */
export function useChatThreads(
  options: {
    /** The open thread, controlled by the host (e.g. from its URL); changing it opens that thread. */
    readonly threadId?: string | null;
    /** The open thread changed: picked, started, created by a first message or deleted. */
    readonly onThreadChange?: (id: string | null) => void;
  } = {},
) {
  const { threadId, onThreadChange } = options;
  const list = useThreads();
  // `active` is the open thread; `mounted` is what the chat was opened with,
  // which stays null while a new chat streams its first turn.
  const [open, setOpen] = useState(() => ({
    active: threadId ?? null,
    mounted: threadId ?? null,
    key: 0,
  }));
  // The host moved to another thread: open it. Only a change of the prop
  // counts, so a host that keeps passing null doesn't close a new chat.
  const [hostThread, setHostThread] = useState(threadId);
  if (threadId !== undefined && threadId !== hostThread) {
    setHostThread(threadId);
    if (threadId !== open.active)
      setOpen((current) => ({ active: threadId, mounted: threadId, key: current.key + 1 }));
  }
  const select = (id: string | null) => {
    if (id === open.active && id !== null) return;
    setOpen((current) => ({ active: id, mounted: id, key: current.key + 1 }));
    onThreadChange?.(id);
  };
  const remove = async (id: string) => {
    await list.remove(id);
    if (id === open.active) select(null);
  };
  const onThread = (id: string) => {
    setOpen((current) => ({ ...current, active: id }));
    list.reload();
    onThreadChange?.(id);
  };
  return {
    threads: list.threads,
    /** How many days an unused thread is kept; null until the threads load. */
    retentionDays: list.retentionDays,
    error: list.error,
    activeId: open.active,
    /** The open thread's title; "New chat" before a new one is named. */
    title:
      list.threads?.find((thread) => thread.id === open.active)?.title ??
      (open.active ? "" : "New chat"),
    select,
    startNew: () => select(null),
    remove,
    reload: list.reload,
    /** For `<ThreadList>`; add `footer`, `empty` or `className` as you like. */
    listProps: {
      threads: list.threads,
      error: list.error,
      activeId: open.active,
      onSelect: select,
      onNew: () => select(null),
      onDelete: remove,
    },
    /** For `<EmbedChat>`, with `key={chatKey}`; add any other chat props. */
    chatProps: { threadId: open.mounted, onThread },
    /** Changes when another thread opens, so the chat starts fresh. */
    chatKey: open.key,
  };
}

/** An embedded chat turn: the shared turn, plus the dashboards the assistant made or changed. */
export type EmbedTurn = ChatTurn & { readonly dashboards?: readonly DashboardChange[] };

/** A stored thread's items as turns: each user message starts one. */
export function turnsOf(items: readonly ThreadItem[]): EmbedTurn[] {
  const turns: EmbedTurn[] = [];
  for (const item of items) {
    if (item.kind === "user") {
      turns.push({ kind: "turn", user: item.text, replies: [], steps: [], at: "" });
      continue;
    }
    const turn = turns.at(-1);
    if (!turn) continue;
    let updated: EmbedTurn;
    if (item.kind === "assistant") updated = { ...turn, replies: [...turn.replies, item.text] };
    else if (item.kind === "dashboard")
      updated = {
        ...turn,
        dashboards: [
          ...(turn.dashboards ?? []),
          { action: item.action, dashboardId: item.dashboardId, title: item.title },
        ],
      };
    else if (item.kind === "step")
      updated = {
        ...turn,
        steps: [
          ...turn.steps,
          {
            label: item.label,
            ok: item.ok,
            ...(item.failure ? { failure: item.failure } : {}),
          },
        ],
      };
    else if (item.kind === "answer")
      updated = {
        ...turn,
        answers: [
          ...(turn.answers ?? []),
          {
            answerId: item.answerId,
            title: item.title,
            dataset: item.dataset,
            query: item.query,
            chart: item.chart,
            afterReply: turn.replies.length,
          } satisfies TurnAnswer,
        ],
      };
    // An item kind this client doesn't know yet is skipped, never drawn as a card.
    else continue;
    turns[turns.length - 1] = updated;
  }
  return turns;
}

/**
 * What the chat says at a usage limit. A daily message limit says whose it is
 * and when it's back: "You've used today's questions. They're back at 1:00 AM
 * (in 5 hours)." A monthly token cap shows the server's own message.
 */
export function usageLimitText(
  refusal: {
    readonly limit?: EmbedUsageLimit;
    readonly message?: string;
    readonly resetsAt?: string;
  },
  now = new Date(),
): string {
  if (refusal.limit === "tenant-tokens" || refusal.limit === "organization-tokens")
    return refusal.message ?? "The assistant has reached this month's usage limit.";
  const who =
    refusal.limit === "tenant-messages"
      ? "Your team has used today's questions."
      : "You've used today's questions.";
  if (!refusal.resetsAt) return `${who} They're back tomorrow.`;
  const at = new Date(refusal.resetsAt);
  const hours = Math.max(1, Math.round((at.getTime() - now.getTime()) / 3_600_000));
  const time = at.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  return `${who} They're back at ${time} (in ${hours} ${hours === 1 ? "hour" : "hours"}).`;
}

type DashboardEvent = Extract<TurnEvent, { type: "dashboard" }>;

/**
 * A thread's conversation for the shared chat components: its turns, the
 * reply as it streams, `send`, the queue and `stop`. With no `threadId` the
 * first message creates the thread, which then keeps streaming; to open
 * another thread, remount (e.g. with `key={threadId}`). Headless: render it however you like, or
 * use `<EmbedChat>`. The embed API only runs analytics tools; nothing here
 * can reach a data model's editing tools.
 *
 * `dashboardId` is the dashboard open beside the chat: each message names it,
 * so the assistant can add to it. `onDashboard` hears when the assistant
 * created or changed one, e.g. to open or reload it.
 */
export function useEmbedChat(
  threadId: string | null,
  options: {
    readonly onThread?: (id: string, title: string) => void;
    readonly dashboardId?: string | null;
    readonly onDashboard?: (change: DashboardChange & { readonly revision: number }) => void;
  } = {},
) {
  const { client, onEvent, pageFilters, setUsage, setLimitHold } = useEmbed();
  // The thread this mounted with; a new one gets its id mid-turn without reloading.
  const [openThreadId] = useState(threadId);
  // The thread a reply runs in, once known: a new chat's first message creates it, and
  // following or stopping that reply reads it from here.
  const currentThread = useRef(openThreadId);
  const transport: ChatTransport<EmbedTurn, ChatThreadView<EmbedTurn>, DashboardEvent> = {
    load: async () => {
      const id = currentThread.current;
      if (!id) return null;
      const thread = await client.getThread(id);
      return {
        id: thread.id,
        title: thread.title,
        entries: turnsOf(thread.items),
        ...(thread.running ? { running: true } : {}),
      };
    },
    // A reply still running after a reload or remount: its events from the start, then live.
    resume: async (id, signal) => {
      const events = await client.resumeTurn(id, signal).catch(() => null);
      if (!events) return null;
      return (async function* (): AsyncGenerator<ChatStreamEvent<EmbedTurn> | DashboardEvent> {
        for await (const event of events) {
          // The answer's host event already went out while it streamed the first time.
          if (event.type === "answer") {
            const { type, answerId, title, dataset, query, chart } = event;
            yield { type, answerId, title, dataset, query, chart };
          } else yield event;
        }
      })();
    },
    // Replies run on the server whatever the connection does; Stop asks it to stop.
    stop: async (id) => {
      const target = id ?? currentThread.current;
      if (target) await client.stopTurn(target).catch(() => false);
    },
    async *send(request, signal): AsyncGenerator<ChatStreamEvent<EmbedTurn> | DashboardEvent> {
      let id = request.threadId;
      try {
        if (!id) {
          const created = await client.createThread();
          id = created.id;
          currentThread.current = created.id;
          yield { type: "thread", id: created.id, title: created.title };
        }
        const context = {
          ...(options.dashboardId ? { dashboardId: options.dashboardId } : {}),
          ...(pageFilters.length ? { pageFilters } : {}),
        };
        const events = Object.keys(context).length
          ? client.sendMessage(id, request.text, signal, context)
          : client.sendMessage(id, request.text, signal);
        for await (const event of events) {
          if (event.type === "answer") {
            const answer = {
              answerId: event.answerId,
              title: event.title,
              dataset: event.dataset,
              query: event.query,
              chart: event.chart,
            };
            onEvent({ type: "answer", threadId: id, answer, rowCount: event.rowCount });
            yield { type: "answer", ...answer };
          } else if (event.type === "error") {
            onEvent({ type: "error", code: "HQ_EMBED_TURN_FAILED", message: event.message });
            yield event;
          } else yield event;
        }
      } catch (cause) {
        if (signal.aborted) throw cause;
        const code = cause instanceof EmbedRequestError ? cause.code : "HQ_EMBED_TURN_FAILED";
        const message = (cause as Error).message;
        if (code === EMBED_USAGE_LIMIT_CODE) {
          // The server's wire shape: `error.limit` and `Retry-After`.
          const { limit, retryAfterSeconds } = cause instanceof EmbedRequestError ? cause.info : {};
          const refusal = {
            message,
            ...(limit ? { limit } : {}),
            ...(retryAfterSeconds
              ? { resetsAt: new Date(Date.now() + retryAfterSeconds * 1_000).toISOString() }
              : {}),
          };
          onEvent({
            type: "usageLimit",
            message,
            ...(limit ? { limit } : {}),
            ...(retryAfterSeconds ? { retryAfterSeconds } : {}),
          });
          setLimitHold(refusal);
          // The chat shows this as the turn's outcome: say when it comes back.
          throw new Error(usageLimitText(refusal));
        } else onEvent({ type: "error", code, message });
        throw cause;
      } finally {
        // Each turn spends a message; read what's left (not every API has /embed/usage).
        if (!signal.aborted)
          void Promise.resolve()
            .then(() => client.getUsage())
            .then(setUsage, () => undefined);
      }
    },
  };
  return useChatThread({
    transport,
    loadKey: openThreadId,
    threadId: openThreadId,
    ...(options.onThread ? { onThread: options.onThread } : {}),
    onEvent: (event, controls) => {
      const change = { action: event.action, dashboardId: event.dashboardId, title: event.title };
      controls.updatePending((turn) => ({
        ...turn,
        dashboards: [...(turn.dashboards ?? []), change],
      }));
      onEvent({ type: "dashboardSaved", dashboardId: event.dashboardId, revision: event.revision });
      options.onDashboard?.({ ...change, revision: event.revision });
    },
  });
}

/** The end user's dashboards, or those shared in their tenant, newest first. */
export function useDashboards(scope: "mine" | "shared" = "mine") {
  const { client } = useEmbed();
  const [state, setState] = useState<{
    readonly key: string;
    readonly dashboards: readonly DashboardSummary[] | null;
    readonly error: string | null;
  } | null>(null);
  const [reloads, setReloads] = useState(0);
  const key = `${scope}#${reloads}`;
  useEffect(() => {
    let live = true;
    client.listDashboards(scope).then(
      (dashboards) => live && setState({ key, dashboards, error: null }),
      (cause: unknown) =>
        live && setState({ key, dashboards: null, error: (cause as Error).message }),
    );
    return () => {
      live = false;
    };
  }, [client, scope, key]);
  const current = state?.key === key ? state : null;
  return {
    dashboards: current?.dashboards ?? null,
    error: current?.error ?? null,
    loading: current === null,
    reload: useCallback(() => setReloads((count) => count + 1), []),
  };
}

export type DashboardStatus = "loading" | "ready" | "not-found" | "no-access" | "error";

/**
 * One dashboard, live: its document (each tile re-runs on Published as the
 * end user), what can no longer run, and the owner's actions. Saves carry
 * the revision they started from, so a save over someone else's change is
 * refused (`stale`) instead of overwriting it.
 */
export function useEmbedDashboard(
  dashboardId: string | null,
  /** Change it to load again, e.g. after the assistant updated the dashboard. */
  refresh: number = 0,
) {
  const { client, onEvent, pageFilters } = useEmbed();
  const [state, setState] = useState<{
    readonly key: string;
    readonly dashboard: Dashboard | null;
    readonly status: DashboardStatus;
    readonly error: string | null;
  } | null>(null);
  const [reloads, setReloads] = useState(0);
  const key = `${dashboardId}#${reloads}#${refresh}`;
  useEffect(() => {
    if (!dashboardId) return;
    const controller = new AbortController();
    client.getDashboard(dashboardId, controller.signal).then(
      (dashboard) => setState({ key, dashboard, status: "ready", error: null }),
      (cause: unknown) => {
        if (controller.signal.aborted) return;
        const status =
          cause instanceof EmbedRequestError && cause.status === 404
            ? "not-found"
            : cause instanceof EmbedRequestError && cause.status === 403
              ? "no-access"
              : "error";
        setState({ key, dashboard: null, status, error: (cause as Error).message });
      },
    );
    return () => controller.abort();
  }, [client, dashboardId, key]);
  const current = state?.key === key ? state : null;
  const reload = useCallback(() => setReloads((count) => count + 1), []);
  const [saving, setSaving] = useState(false);
  const [actionError, setActionError] = useState<{
    readonly message: string;
    /** Someone else saved first: reload, then apply the change again. */
    readonly stale: boolean;
  } | null>(null);
  // While a reload runs, the dashboard that was showing stays.
  const [shown, setShown] = useState<Dashboard | null>(null);
  if (current?.dashboard && current.dashboard !== shown) setShown(current.dashboard);
  const dashboard =
    current?.dashboard ?? (shown && shown.id === dashboardId && !current ? shown : null);
  const runTile = useCallback(
    async (
      tileId: string,
      body: Parameters<typeof client.runDashboardTile>[2] = {},
      signal?: AbortSignal,
    ) => {
      if (!dashboard) throw new Error("The dashboard is not ready.");
      // The provider's page filters narrow a tile here as they do in
      // `<Dashboard>`, chat and answer cards, unless the caller sends its own.
      return client.runDashboardTile(
        dashboard.id,
        tileId,
        { ...(pageFilters.length ? { pageFilters } : {}), ...body },
        signal,
      );
    },
    [client, dashboard, pageFilters],
  );

  /** Runs an owner action, keeping its result and reporting a refusal. */
  const act = async <T>(run: () => Promise<T>): Promise<T | null> => {
    setSaving(true);
    setActionError(null);
    try {
      return await run();
    } catch (cause) {
      setActionError({
        message: (cause as Error).message,
        stale: cause instanceof EmbedRequestError && cause.code === "HQ_CLOUD_DASHBOARD_STALE",
      });
      return null;
    } finally {
      setSaving(false);
    }
  };
  return {
    dashboard,
    status: !dashboardId
      ? ("not-found" as DashboardStatus)
      : (current?.status ?? (dashboard ? "ready" : "loading")),
    error: current?.error ?? null,
    /** The last save, share or duplicate that failed, e.g. a stale save. */
    actionError,
    saving,
    reload: () => {
      setActionError(null);
      reload();
    },
    /** Runs one saved tile through the dashboard endpoint for custom renderers. */
    runTile,
    save: (document: DashboardDocument) =>
      act(async () => {
        if (!dashboard) return null;
        const saved = await client.saveDashboard(dashboard.id, document, dashboard.revision);
        setState({ key, dashboard: saved, status: "ready", error: null });
        onEvent({ type: "dashboardSaved", dashboardId: saved.id, revision: saved.revision });
        return saved;
      }),
    share: (shared: boolean) =>
      act(async () => {
        if (!dashboard) return null;
        const now = await client.shareDashboard(dashboard.id, shared);
        setState({
          key,
          dashboard: { ...dashboard, sharedAt: now ? new Date().toISOString() : null },
          status: "ready",
          error: null,
        });
        return now;
      }),
    duplicate: () =>
      act(async () => {
        if (!dashboard) return null;
        const copy = await client.duplicateDashboard(dashboard.id);
        onEvent({ type: "dashboardSaved", dashboardId: copy.id, revision: copy.revision });
        return copy;
      }),
  };
}

/** What each headless hook returns, for hosts that build their own UI. */
export type EmbedChatState = ReturnType<typeof useEmbedChat>;
export type ThreadsState = ReturnType<typeof useThreads>;
export type ChatThreadsState = ReturnType<typeof useChatThreads>;
export type DashboardsState = ReturnType<typeof useDashboards>;
export type EmbedDashboardState = ReturnType<typeof useEmbedDashboard>;

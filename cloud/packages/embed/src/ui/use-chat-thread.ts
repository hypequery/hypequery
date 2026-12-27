"use client";
import { useCallback, useEffect, useInsertionEffect, useRef, useState } from "react";
import { isTurnEnd, type TurnEndReason } from "../protocol";
import type {
  ChatEntry,
  ChatTurn,
  ChatTurnStatus,
  ChatView,
  PendingTurn,
  QueuedMessage,
} from "./types";
import {
  endedIn,
  FOLLOW_INTERVAL_MS,
  KNOWN,
  settled,
  turnKey,
  withPending,
  type ChatSendRequest,
  type ChatStreamEvent,
  type ChatThreadView,
  type ChatTurnControls,
  type ChatTurnOutcome,
  type Played,
  type UseChatThreadOptions,
} from "./chat-thread-model";

/** React 18-compatible stable callback with the current render's implementation. */
function useEffectEvent<T extends (...args: never[]) => unknown>(handler: T): T {
  const handlerRef = useRef(handler);
  // Set in an insertion effect, not during render: it runs before the effects
  // that call the handler, and a render React abandons leaves the ref alone.
  useInsertionEffect(() => {
    handlerRef.current = handler;
  });
  return useCallback((...args: Parameters<T>) => handlerRef.current(...args), []) as T;
}

/** How a message is shown and, if its turn is never stored, what goes back in the composer. */
export type ChatSendOptions = {
  /** A short label shown instead of the message. */
  readonly displayText?: string;
  readonly mentions?: readonly string[];
  /** What the member typed, where the page added to it: this goes back, not the message. */
  readonly typed?: string;
  /** The text went back to the composer: restore what was sent with it. */
  readonly onReturned?: () => void;
};

/**
 * One stored chat thread: loading it, sending a turn and streaming the reply,
 * queueing messages sent meanwhile, and stopping. The app's assistant chats and
 * the embedded chat both build on it, each with its own transport.
 */
export function useChatThread<
  T extends ChatTurn = ChatTurn,
  V extends ChatThreadView<T> = ChatThreadView<T>,
  E extends { readonly type: string } = never,
>(options: UseChatThreadOptions<T, V, E>) {
  const { transport, loadKey, readOnly = false, held = false } = options;
  const initial =
    loadKey !== null && options.initialView !== undefined && !options.initialView?.running
      ? { view: options.initialView }
      : null;
  // The chat this mounted to open. A new chat that gets its id mid-turn keeps
  // streaming instead of reloading; opening another chat remounts.
  const [threadId, setThreadId] = useState<string | null>(
    initial?.view?.id ?? options.threadId ?? null,
  );
  const [title, setTitle] = useState<string | null>(initial?.view?.title ?? null);
  const [entries, setEntries] = useState<readonly ChatEntry<T>[]>(initial?.view?.entries ?? []);
  // A turn must not start until its chat is in, or the load would overwrite it.
  const [loadedKey, setLoadedKey] = useState<string | null>(initial ? loadKey : null);
  // The page's thread stands in for the first load, once.
  const loadedByPage = useRef(initial);
  // Nothing to load without a loader: the chat is ready as it is.
  const loading = loadKey !== null && transport.load !== undefined && loadedKey !== loadKey;
  const [loadError, setLoadError] = useState<string | null>(null);
  // Bumped by "Try again" after a failed load, to load the same chat again.
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [input, setInput] = useState("");
  const [streaming, setStreaming] = useState<string | null>(null);
  const [activity, setActivity] = useState<string | null>(null);
  const [chatError, setChatError] = useState<string | null>(null);
  const [chatNotice, setChatNotice] = useState<string | null>(null);
  const [queued, setQueued] = useState<readonly QueuedMessage[]>([]);
  // A failed or stopped turn holds the queue until the next send.
  const [queueHeld, setQueueHeld] = useState(false);
  const queuedId = useRef(0);

  const [status, setStatus] = useState<ChatTurnStatus>("idle");
  // The status now, for guards that run before the next render: two sends in one tick start one turn.
  const statusRef = useRef<ChatTurnStatus>("idle");
  /** Counts turns, so each ends once however many paths see it end. */
  const turnNumber = useRef(0);
  const endedTurn = useRef(0);
  /** The stream this page reads for the turn (a send or a rejoin), for Stop. */
  const turnRef = useRef<AbortController | null>(null);
  /** Stop's request to the server: what the turn kept is read once it's done. */
  const stopping = useRef<Promise<void> | null>(null);
  /** The running turn this page rejoined, so a reload of it only follows. */
  const rejoined = useRef<string | null>(null);
  const unmounted = useRef(false);

  /** Moves the turn on; leaving idle starts one for the host (its busy flag, `onTurnStart`). */
  const moveTo = (next: Exclude<ChatTurnStatus, "idle">) => {
    const starting = statusRef.current === "idle";
    statusRef.current = next;
    setStatus(next);
    if (!starting) return;
    turnNumber.current += 1;
    stopping.current = null;
    options.setBusy?.(true);
    options.onTurnStart?.();
  };

  /**
   * Every way a turn ends comes here, once: a send, a rejoined turn, a
   * followed one. One that didn't finish holds the queue, so queued messages
   * don't follow a failure or a stop.
   */
  const finishTurn = async (outcome: Omit<ChatTurnOutcome, "finished">) => {
    if (statusRef.current === "idle" || endedTurn.current === turnNumber.current) return;
    endedTurn.current = turnNumber.current;
    setStreaming(null);
    setActivity(null);
    if (outcome.ended !== "finished") setQueueHeld(true);
    try {
      await options.afterTurn?.({ ...outcome, finished: outcome.ended === "finished" });
    } finally {
      statusRef.current = "idle";
      setStatus("idle");
      options.setBusy?.(false);
    }
  };

  /** Leaving the page ends its turn here: a stream it read stops, and nothing waits on the rest. */
  const leave = useEffectEvent(() => {
    unmounted.current = true;
    turnRef.current?.abort();
    // A send or a rejoin ends itself once its stream stops; a followed turn has none.
    if (statusRef.current === "following")
      void finishTurn({
        ended: "stopped",
        stored: true,
        aborted: true,
        reload: false,
        threadId,
        title,
      });
  });
  useEffect(() => {
    unmounted.current = false;
    return () => leave();
  }, []);

  /** Changes the turn in progress, leaving every stored entry as it is. */
  const mapPending = (change: (turn: PendingTurn<T>) => ChatEntry<T>) =>
    setEntries((current) =>
      current.map((entry) => ("pending" in entry ? change(entry as PendingTurn<T>) : entry)),
    );

  /** How a turn that streamed to `done` ended: stored, and failed if it said an error. */
  const outcomeOf = (played: Played) =>
    ({ ended: played.failure ? "failed" : "finished", stored: true }) as const;

  /**
   * The thread as the server holds it once a Stop sent meanwhile has reached
   * it, when `when` still holds then; undefined when it can't be read now.
   */
  const loadAfterStop = async (when: () => boolean = () => true) => {
    await stopping.current;
    if (!transport.load || !when()) return undefined;
    return transport.load(new AbortController().signal).catch(() => undefined);
  };

  /** Shows a thread as the server holds it, e.g. after loading or compacting it. */
  const replaceThread = (view: ChatThreadView<T> | null) => {
    setThreadId(view?.id ?? null);
    setTitle(view?.title ?? null);
    setEntries(view?.entries ?? []);
  };

  /**
   * Like `replaceThread`; a turn running there shows in progress, and the
   * chat rejoins it live (once per turn, when the server can replay it) or
   * follows its stored checkpoints until it ends.
   */
  const showView = (view: V | null) => {
    if (!view?.running) return replaceThread(view);
    replaceThread(withPending<T, V>(view));
    setActivity("Still working");
    if (statusRef.current === "rejoining") return;
    if (transport.resume && rejoined.current !== turnKey(view)) void rejoin(view);
    else if (statusRef.current !== "following") moveTo("following");
  };

  /** A rejoined or followed turn ended on the server: show it as stored, and end it. */
  const settle = async (view: V | null) => {
    replaceThread(view);
    options.onLoaded?.(view);
    await finishTurn({
      ended: endedIn(view),
      stored: view !== null,
      aborted: false,
      reload: true,
      threadId: view?.id ?? null,
      title: view?.title ?? null,
    });
  };

  /**
   * After a rejoined stream that didn't bring the stored turn (none to
   * rejoin, dropped, failed or stopped): the server's copy says how it
   * stands. Still running, or unreadable for now: follow it.
   */
  const settleFromServer = async (turnView: V) => {
    const ids = { threadId: turnView.id, title: turnView.title, reload: true };
    if (unmounted.current || !transport.load)
      return finishTurn({ ended: "stopped", stored: true, aborted: unmounted.current, ...ids });
    const view = await loadAfterStop();
    if (unmounted.current)
      return finishTurn({ ended: "stopped", stored: true, aborted: true, ...ids });
    if (view === undefined || view?.running) {
      if (view) replaceThread(withPending<T, V>(view));
      setActivity("Still working");
      moveTo("following");
      return;
    }
    await settle(view);
  };

  /**
   * Plays a turn's events into the turn in progress: text, steps, answer cards
   * and how it ended. A live send and a rejoined replay both go through here.
   */
  const playTurn = async (
    events: AsyncIterable<ChatStreamEvent<T> | E>,
    onThreadEvent: (id: string, title: string) => void,
    /** A replay from the start: the host's own events already happened once, so they're skipped. */
    replay = false,
  ): Promise<Played> => {
    const updatePending = (change: (turn: PendingTurn<T>) => PendingTurn<T>) => mapPending(change);
    const controls: ChatTurnControls<T> = { updatePending, setEntries };
    // Text after a tool call or thinking starts a new paragraph.
    let newBlock = false;
    // The reply so far, for a turn the server doesn't return (embedded chat).
    let streamed = "";
    let replies: string[] = [];
    let finished = false;
    let failure: string | null = null;
    let ended: TurnEndReason | null = null;
    /** Text streamed before an answer card becomes a reply above it. */
    const flush = () => {
      if (streamed.trim()) {
        const reply = streamed;
        replies = [...replies, reply];
        updatePending((turn) => ({ ...turn, replies: [...turn.replies, reply] }));
      }
      streamed = "";
      setStreaming("");
    };
    for await (const event of events) {
      if (!KNOWN.has(event.type)) {
        if (!replay) options.onEvent?.(event as E, controls);
        continue;
      }
      const known = event as ChatStreamEvent<T>;
      if (known.type === "thread") {
        onThreadEvent(known.id, known.title);
        setThreadId(known.id);
        setTitle(known.title);
      } else if (known.type === "text") {
        const separator = newBlock && streamed ? "\n\n" : "";
        newBlock = false;
        streamed += separator + known.delta;
        setActivity(null);
        setStreaming(streamed);
      } else if (known.type === "activity") {
        newBlock = true;
        setActivity(known.label);
      } else if (known.type === "step") {
        const step = {
          label: known.label,
          ok: known.ok,
          ...(known.answerId ? { answerId: known.answerId } : {}),
          ...(known.failure ? { failure: known.failure } : {}),
        };
        updatePending((turn) => ({ ...turn, steps: [...turn.steps, step] }));
      } else if (known.type === "answer") {
        flush();
        const placed = {
          answerId: known.answerId,
          title: known.title,
          dataset: known.dataset,
          query: known.query,
          chart: known.chart,
          afterReply: replies.length,
        };
        // A corrected query with the same title replaces the card it corrects.
        updatePending((turn) => ({
          ...turn,
          answers: [
            ...(turn.answers ?? []).filter((answer) => answer.title !== placed.title),
            placed,
          ],
        }));
      } else if (known.type === "notice") setChatNotice(known.message);
      else if (known.type === "error") failure = known.message;
      else if (known.type === "end") {
        if (isTurnEnd(known)) ended = known.reason;
      } else if (known.type === "done") {
        finished = true;
        const stored = known.entry;
        if (!stored) flush();
        // The streamed turn, kept as it is, when the server returned none.
        mapPending((turn) => stored ?? settled(turn));
      }
    }
    return { finished, failure, ended };
  };

  /** Rejoins a running turn: replays it from the start into the turn in progress, then live. */
  const rejoin = async (view: V) => {
    rejoined.current = turnKey(view);
    moveTo("rejoining");
    const controller = new AbortController();
    turnRef.current = controller;
    let played: Played | null = null;
    try {
      const events = await transport.resume!(view.id, controller.signal);
      if (events) {
        // The replay rebuilds the turn, so it starts from the member's message alone.
        mapPending((turn) => ({ ...turn, replies: [], steps: [], answers: undefined }));
        setStreaming("");
        setActivity("Thinking");
        played = await playTurn(events, () => {}, true);
      }
    } catch {
      // Dropped while rejoining: the stored checkpoints still show how it goes.
    } finally {
      if (turnRef.current === controller) turnRef.current = null;
      setStreaming(null);
    }
    if (!played?.finished) return settleFromServer(view);
    if (played.failure) setChatError(played.failure);
    await finishTurn({
      ...outcomeOf(played),
      aborted: false,
      reload: true,
      threadId: view.id,
      title: view.title,
    });
  };

  /** One check on a followed turn: still running (shown as it stored itself), or ended. */
  const checkFollowed = async (signal: AbortSignal) => {
    const view = await transport.load?.(signal).catch(() => undefined);
    if (signal.aborted || view === undefined || statusRef.current !== "following") return;
    if (view?.running) return showView(view);
    await settle(view);
  };
  const follow = useEffectEvent((signal: AbortSignal) => checkFollowed(signal));
  const following = status === "following";
  useEffect(() => {
    if (!following) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const tick = async () => {
      await follow(controller.signal);
      if (!controller.signal.aborted) timer = setTimeout(() => void tick(), FOLLOW_INTERVAL_MS);
    };
    timer = setTimeout(() => void tick(), FOLLOW_INTERVAL_MS);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [following]);

  const load = useEffectEvent((signal: AbortSignal) => {
    const open = transport.load;
    if (!open) return;
    void open(signal)
      .then((view) => {
        showView(view);
        options.onLoaded?.(view);
      })
      .catch((error: unknown) => {
        if (!signal.aborted)
          setLoadError(error instanceof Error ? error.message : "Could not load this chat.");
      })
      .finally(() => {
        if (!signal.aborted) setLoadedKey(loadKey);
      });
  });
  const loadedFromPage = useEffectEvent((view: V | null) => options.onLoaded?.(view));
  useEffect(() => {
    if (loadKey === null) return;
    const fromPage = loadedByPage.current;
    loadedByPage.current = null;
    if (fromPage) {
      loadedFromPage(fromPage.view);
      return;
    }
    const controller = new AbortController();
    load(controller.signal);
    return () => controller.abort();
  }, [loadKey, loadAttempt]);

  /** Loads the chat again after a failure, e.g. a dropped connection. */
  const retryLoad = () => {
    setLoadError(null);
    setLoadedKey(null);
    setLoadAttempt((attempt) => attempt + 1);
  };

  /** Nothing else holds the chat: a message can go now. */
  const canSend = status === "idle" && !options.busy && !readOnly && !loading && !held;

  /** Runs `then` unless something else was typed meanwhile, which stays in the composer. */
  const ifComposerEmpty = useEffectEvent((then: () => void) => {
    if (!input.trim()) then();
  });

  /**
   * Sends `message`, or the composer's text when there is none. The composer
   * is cleared only when the text was its own, and a failed turn's text comes
   * back only into an empty composer, so a draft typed meanwhile stays.
   */
  const send = async (message?: string, sendOptions: ChatSendOptions = {}) => {
    const fromComposer = message === undefined;
    const text = (message ?? input).trim();
    if (!text || statusRef.current !== "idle" || options.busy || readOnly || loading || held)
      return false;
    moveTo("sending");
    setQueueHeld(false);
    // How many turns the server held before this one: a reload with more (or one running) kept it.
    const storedBefore = entries.filter((entry) => !("pending" in entry)).length;
    const mentions = sendOptions.mentions ?? [];
    const pending = {
      kind: "turn",
      user: sendOptions.displayText ?? text,
      replies: [],
      steps: [],
      ...(mentions.length ? { mentions } : {}),
      at: new Date().toISOString(),
      pending: true,
    } as unknown as PendingTurn<T>;
    let thread = threadId ? { id: threadId, title: title ?? "" } : null;
    setEntries((current) => [...current, pending]);
    if (fromComposer) setInput("");
    setChatError(null);
    setChatNotice(null);
    setStreaming("");
    setActivity("Thinking");
    const controller = new AbortController();
    turnRef.current = controller;
    let played: Played = { finished: false, failure: null, ended: null };
    let dropped: unknown = null;
    try {
      const request: ChatSendRequest = {
        threadId,
        text,
        mentions,
        ...(sendOptions.displayText ? { displayText: sendOptions.displayText } : {}),
      };
      played = await playTurn(transport.send(request, controller.signal), (id, name) => {
        if (id !== thread?.id) options.onThread?.(id, name);
        thread = { id, title: name };
      });
    } catch (error) {
      dropped = error;
    } finally {
      if (turnRef.current === controller) turnRef.current = null;
    }
    const aborted = controller.signal.aborted;
    const ids = { threadId: thread?.id ?? null, title: thread?.title ?? null };
    if (played.finished) {
      if (played.failure) setChatError(played.failure);
      await finishTurn({ ...outcomeOf(played), aborted, reload: false, ...ids });
      return true;
    }
    // A server that runs turns on its own may have kept this one (still running, stopped or
    // failed): show it as it holds it, once a Stop has reached it. Not after leaving the page:
    // nothing would show it, or stop a rejoin it started.
    const view = await loadAfterStop(() => Boolean(transport.stop && thread && !unmounted.current));
    if (view && !unmounted.current && (view.running || view.entries.length > storedBefore)) {
      // Still running: the chat rejoins or follows it, and that ends the turn.
      showView(view);
      if (!view.running)
        await finishTurn({ ended: endedIn(view), stored: true, aborted, reload: false, ...ids });
      return false;
    }
    // Nothing was stored for this turn, so it leaves the conversation. The message itself, not
    // its short label, goes back: sending it again must repeat the same request (a label such
    // as "Fix with AI" carries none of it). A page that added to what was typed says what was.
    setEntries((current) => current.filter((entry) => !("pending" in entry)));
    if (sendOptions.onReturned) ifComposerEmpty(sendOptions.onReturned);
    setInput((current) => (current.trim() ? current : (sendOptions.typed ?? text)));
    const stopped = aborted || played.ended === "stopped";
    if (!stopped)
      setChatError(
        played.failure ??
          (dropped instanceof Error && dropped.message
            ? dropped.message
            : "The connection ended early."),
      );
    await finishTurn({
      ended: stopped ? "stopped" : "failed",
      stored: false,
      aborted,
      reload: false,
      ...ids,
    });
    return false;
  };

  /** Holds a message until the reply in progress, and any queued before it, are done. */
  const enqueue = (message: string, mentions: readonly string[] = []) => {
    const text = message.trim();
    if (!text || readOnly) return false;
    // Read now: the updater runs later, after any other message queued meanwhile.
    const id = ++queuedId.current;
    setQueued((current) => [...current, { id, text, mentions }]);
    setInput("");
    setQueueHeld(false);
    return true;
  };
  const unqueue = (id: number) =>
    setQueued((current) => current.filter((message) => message.id !== id));

  const sendQueued = useEffectEvent((message: QueuedMessage) => {
    setQueued((current) => current.filter((queuedMessage) => queuedMessage.id !== message.id));
    void send(message.text, { mentions: message.mentions });
  });
  const nextQueued = queued[0];
  useEffect(() => {
    // Starts the next turn once the chat is free.
    if (nextQueued && canSend && !queueHeld) sendQueued(nextQueued);
  }, [nextQueued, canSend, queueHeld]);

  const running = status !== "idle";
  // A server that runs turns on its own is stopped by thread: a new chat's Stop waits for its
  // id (the turn's first event), or the server would run on in a chat the member never sees.
  // Without one, Stop closes the stream this page reads, so there must be one.
  const stoppable = (current: ChatTurnStatus, thread: string | null) =>
    transport.stop
      ? current !== "idle" && thread !== null
      : current === "sending" || current === "rejoining";
  const canStop = stoppable(status, threadId);

  /**
   * Stops the reply. A server that runs turns on its own stops it there and
   * keeps what it did, marked stopped; otherwise nothing of it is kept. The
   * path that runs the turn (a send, a rejoin, following) then shows how it
   * ended, once the server has stopped it.
   */
  const stop = () => {
    if (!stoppable(statusRef.current, threadId)) return;
    turnRef.current?.abort();
    if (!transport.stop || threadId === null) return;
    const request = transport.stop(threadId).catch(() => {});
    stopping.current = request;
    // Nothing streams while following: check now rather than at the next poll.
    if (statusRef.current === "following")
      void request.then(() => checkFollowed(new AbortController().signal));
  };

  const chat = {
    threadId,
    title,
    entries,
    loading,
    loadError,
    retryLoad,
    input,
    setInput,
    streaming,
    activity,
    chatError,
    setChatError,
    chatNotice,
    status,
    running,
    canStop,
    canSend,
    send,
    queued,
    queueHeld,
    enqueue,
    unqueue,
    stop,
    replaceThread,
    setEntries,
  };
  return chat satisfies ChatView<T>;
}

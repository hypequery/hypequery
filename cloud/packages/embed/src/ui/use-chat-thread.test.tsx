// @vitest-environment jsdom
import { act, renderHook, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { ChatTurn } from "./types";
import { FOLLOW_INTERVAL_MS, type ChatStreamEvent, type ChatTransport } from "./chat-thread-model";
import { useChatThread } from "./use-chat-thread";

const ANSWER = {
  answerId: "a1",
  title: "Revenue",
  dataset: "trips",
  query: { measures: ["revenue"] },
  chart: { type: "kpi" as const },
};

/** A transport that replays scripted turns; a script that throws fails the turn. */
function scripted(turns: (ChatStreamEvent[] | Error)[]) {
  const sent: string[] = [];
  let release: (() => void) | null = null;
  const transport: ChatTransport = {
    async *send(request) {
      sent.push(request.text);
      const turn = turns.shift();
      if (!turn) throw new Error("No scripted turn.");
      if (turn instanceof Error) throw turn;
      for (const event of turn) {
        if (event.type === "done") await new Promise<void>((resolve) => (release = resolve));
        yield event;
      }
    },
  };
  return { transport, sent, finish: () => release?.() };
}

const turnAt = (entries: readonly unknown[], index: number) => entries[index] as ChatTurn;

describe("useChatThread", () => {
  it("shows the thread the page loaded without loading it again", async () => {
    const entry: ChatTurn = {
      kind: "turn",
      user: "Hi",
      replies: ["Stored reply"],
      steps: [],
      at: "2026-10-19T00:00:00.000Z",
    };
    const view = { id: "t1", title: "Revenue", entries: [entry] };
    const load = vi.fn(async () => view);
    const onLoaded = vi.fn();
    const { result } = renderHook(() =>
      useChatThread({
        transport: { ...scripted([]).transport, load },
        loadKey: "t1",
        initialView: view,
        onLoaded,
      }),
    );
    expect(result.current.loading).toBe(false);
    expect(result.current.threadId).toBe("t1");
    expect(result.current.entries).toEqual([entry]);
    await waitFor(() => expect(onLoaded).toHaveBeenCalledWith(view));
    expect(load).not.toHaveBeenCalled();
  });

  it("still loads a page's thread whose turn is running, to rejoin it", async () => {
    const view = { id: "t1", title: "Revenue", entries: [], running: true };
    const load = vi.fn(async () => ({ ...view, running: false }));
    const { result } = renderHook(() =>
      useChatThread({
        transport: { ...scripted([]).transport, load },
        loadKey: "t1",
        initialView: view,
      }),
    );
    expect(result.current.loading).toBe(true);
    await waitFor(() => expect(load).toHaveBeenCalled());
  });

  it("streams a reply, places an answer card after the text before it, and keeps a turn the server doesn't return", async () => {
    const { transport, finish } = scripted([
      [
        { type: "thread", id: "t1", title: "Revenue" },
        { type: "text", delta: "Here is revenue." },
        { type: "activity", label: "Running a query" },
        { type: "answer", ...ANSWER },
        { type: "text", delta: "Highest in May." },
        { type: "done" },
      ],
    ]);
    const { result } = renderHook(() => useChatThread({ transport, loadKey: null }));
    act(() => void result.current.send("What's revenue?"));
    await waitFor(() => expect(result.current.streaming).toBe("Highest in May."));
    expect(result.current.threadId).toBe("t1");
    expect(turnAt(result.current.entries, 0)).toMatchObject({
      user: "What's revenue?",
      replies: ["Here is revenue."],
      answers: [{ answerId: "a1", afterReply: 1 }],
      pending: true,
    });
    await act(async () => finish());
    await waitFor(() => expect(result.current.streaming).toBeNull());
    const stored = turnAt(result.current.entries, 0);
    expect(stored.replies).toEqual(["Here is revenue.", "Highest in May."]);
    expect("pending" in stored).toBe(false);
  });

  it("keeps why a query failed on its streamed step", async () => {
    const failure = { category: "input-invalid", code: "HQ_FIELD_UNKNOWN" };
    const { transport } = scripted([
      [
        { type: "step", label: "A query did not run", ok: false, failure },
        { type: "text", delta: "That field isn't available." },
        { type: "done" },
      ],
    ]);
    const { result } = renderHook(() => useChatThread({ transport, loadKey: null }));
    act(() => void result.current.send("Revenue?"));
    await waitFor(() => expect(result.current.streaming).toBe("That field isn't available."));
    expect(turnAt(result.current.entries, 0).steps).toEqual([
      { label: "A query did not run", ok: false, failure },
    ]);
  });

  it("replaces the streamed turn with the one the server stored", async () => {
    const entry: ChatTurn = {
      kind: "turn",
      user: "Hi",
      replies: ["Stored reply"],
      steps: [],
      at: "2026-10-19T00:00:00.000Z",
    };
    const { transport, finish } = scripted([
      [
        { type: "text", delta: "Streamed" },
        { type: "done", entry },
      ],
    ]);
    const { result } = renderHook(() => useChatThread({ transport, loadKey: null }));
    act(() => void result.current.send("Hi"));
    await waitFor(() => expect(result.current.streaming).toBe("Streamed"));
    await act(async () => finish());
    await waitFor(() => expect(result.current.entries).toEqual([entry]));
  });

  it("drops a failed turn and puts the message back in the composer", async () => {
    const { transport } = scripted([new Error("The assistant is unavailable.")]);
    const { result } = renderHook(() => useChatThread({ transport, loadKey: null }));
    await act(async () => void (await result.current.send("Hello")));
    expect(result.current.entries).toEqual([]);
    expect(result.current.input).toBe("Hello");
    expect(result.current.chatError).toBe("The assistant is unavailable.");
  });

  it("puts back the request itself, not its short label, after a failed turn", async () => {
    const { transport } = scripted([new Error("The assistant is unavailable.")]);
    const { result } = renderHook(() => useChatThread({ transport, loadKey: null }));
    await act(
      async () =>
        void (await result.current.send("Exclude rows where users.is_internal is true.", {
          displayText: "users: Exclude them",
        })),
    );
    expect(result.current.input).toBe("Exclude rows where users.is_internal is true.");
  });

  it("puts back what was typed, and says so, when the page added to it", async () => {
    const { transport, sent } = scripted([new Error("Unavailable.")]);
    const onReturned = vi.fn();
    const { result } = renderHook(() => useChatThread({ transport, loadKey: null }));
    await act(
      async () =>
        void (await result.current.send("Wrong number. Check May.", {
          typed: "Check May.",
          onReturned,
        })),
    );
    expect(sent).toEqual(["Wrong number. Check May."]);
    expect(result.current.input).toBe("Check May.");
    expect(onReturned).toHaveBeenCalledOnce();
  });

  it("leaves a message typed meanwhile alone when a turn fails", async () => {
    let fail = () => {};
    const transport: ChatTransport = {
      async *send() {
        await new Promise<void>((resolve) => (fail = resolve));
        throw new Error("Unavailable.");
      },
    };
    const onReturned = vi.fn();
    const { result } = renderHook(() => useChatThread({ transport, loadKey: null }));
    act(
      () =>
        void result.current.send("Wrong number. Check May.", { typed: "Check May.", onReturned }),
    );
    act(() => result.current.setInput("And June?"));
    await act(async () => fail());
    await waitFor(() => expect(result.current.chatError).toBe("Unavailable."));
    expect(result.current.input).toBe("And June?");
    expect(onReturned).not.toHaveBeenCalled();
  });

  it("sends a queued message once the reply finishes, and holds the queue after a failure", async () => {
    const { transport, sent, finish } = scripted([
      [{ type: "text", delta: "First" }, { type: "done" }],
      new Error("Failed"),
      [{ type: "text", delta: "Third" }, { type: "done" }],
    ]);
    const { result } = renderHook(() => useChatThread({ transport, loadKey: null }));
    act(() => void result.current.send("One"));
    await waitFor(() => expect(result.current.streaming).toBe("First"));
    act(() => {
      result.current.enqueue("Two");
      result.current.enqueue("Three");
    });
    expect(result.current.queued.map((message) => message.text)).toEqual(["Two", "Three"]);
    await act(async () => finish());
    // "Two" fails, so "Three" waits for the next send.
    await waitFor(() => expect(sent).toEqual(["One", "Two"]));
    await waitFor(() => expect(result.current.queueHeld).toBe(true));
    expect(result.current.queued.map((message) => message.text)).toEqual(["Three"]);
    expect(sent).toEqual(["One", "Two"]);
  });

  it("reports a new thread once, and tells afterTurn whether the turn was stored", async () => {
    const { transport, finish } = scripted([
      [
        { type: "thread", id: "t1", title: "Revenue" },
        { type: "text", delta: "Hi" },
        { type: "error", message: "The daily limit was reached." },
        { type: "done" },
      ],
    ]);
    const onThread = vi.fn();
    const afterTurn = vi.fn();
    const { result } = renderHook(() =>
      useChatThread({ transport, loadKey: null, onThread, afterTurn }),
    );
    act(() => void result.current.send("Revenue?"));
    await waitFor(() => expect(result.current.streaming).toBe("Hi"));
    await act(async () => finish());
    await waitFor(() => expect(afterTurn).toHaveBeenCalledOnce());
    expect(onThread).toHaveBeenCalledExactlyOnceWith("t1", "Revenue");
    expect(afterTurn).toHaveBeenCalledWith({
      ended: "failed",
      finished: false,
      stored: true,
      aborted: false,
      reload: false,
      threadId: "t1",
      title: "Revenue",
    });
  });

  it("follows a turn still running on the server after a reload, then shows how it ended", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const user = { kind: "turn" as const, user: "Draft it", replies: [], steps: [], at: "" };
    const views = [
      {
        id: "t1",
        title: "Draft",
        running: true,
        entries: [{ ...user, steps: [{ label: "Added events", ok: true }] }],
      },
      {
        id: "t1",
        title: "Draft",
        running: false,
        entries: [{ ...user, replies: ["All four added."] }],
      },
    ];
    const afterTurn = vi.fn();
    const transport: ChatTransport = {
      load: vi.fn(async () => views.shift() ?? null),
      async *send() {},
    };
    const { result } = renderHook(() => useChatThread({ transport, loadKey: "t1", afterTurn }));
    await waitFor(() => expect(result.current.running).toBe(true));
    // In progress: shown as the turn being worked on, with what it stored so far.
    expect(turnAt(result.current.entries, 0)).toMatchObject({
      steps: [{ label: "Added events" }],
      pending: true,
    });
    expect(result.current.activity).toBe("Still working");
    await act(() => vi.advanceTimersByTimeAsync(FOLLOW_INTERVAL_MS));
    await waitFor(() => expect(result.current.running).toBe(false));
    expect(result.current.entries[0]).not.toHaveProperty("pending");
    expect(turnAt(result.current.entries, 0).replies).toEqual(["All four added."]);
    // Its events weren't seen here, so the host reloads what it may have changed.
    expect(afterTurn).toHaveBeenCalledWith(
      expect.objectContaining({ ended: "finished", stored: true, reload: true }),
    );
    vi.useRealTimers();
  });

  it("rejoins a running turn live: replays it from the start, then follows it", async () => {
    const asked = { kind: "turn" as const, user: "Draft it", replies: [], steps: [], at: "" };
    const stored = { ...asked, replies: ["All four added."] };
    let release!: () => void;
    const afterTurn = vi.fn();
    const transport: ChatTransport = {
      load: vi.fn(async () => ({ id: "t1", title: "Draft", running: true, entries: [asked] })),
      async *send() {},
      resume: vi.fn(async () =>
        (async function* () {
          yield { type: "thread" as const, id: "t1", title: "Draft" };
          yield { type: "step" as const, label: "Added events", ok: true };
          yield { type: "text" as const, delta: "All four" };
          await new Promise<void>((resolve) => (release = resolve));
          yield { type: "done" as const, entry: stored };
        })(),
      ),
    };
    const { result } = renderHook(() => useChatThread({ transport, loadKey: "t1", afterTurn }));
    // Live: the replayed step and the text as it streams.
    await waitFor(() => expect(result.current.streaming).toBe("All four"));
    expect(turnAt(result.current.entries, 0)).toMatchObject({
      steps: [{ label: "Added events" }],
      pending: true,
    });
    expect(result.current.running).toBe(true);
    await act(async () => release());
    await waitFor(() => expect(result.current.running).toBe(false));
    expect(result.current.entries).toEqual([stored]);
    expect(transport.resume).toHaveBeenCalledWith("t1", expect.any(AbortSignal));
    expect(afterTurn).toHaveBeenCalledWith(
      expect.objectContaining({ finished: true, stored: true, reload: true }),
    );
  });

  it("polls a running turn it can't rejoin", async () => {
    const asked = { kind: "turn" as const, user: "Draft it", replies: [], steps: [], at: "" };
    const transport: ChatTransport = {
      load: vi.fn(async () => ({ id: "t1", title: "Draft", running: true, entries: [asked] })),
      async *send() {},
      resume: vi.fn(async () => null),
    };
    const { result } = renderHook(() => useChatThread({ transport, loadKey: "t1" }));
    await waitFor(() => expect(transport.resume).toHaveBeenCalledOnce());
    await waitFor(() => expect(result.current.running).toBe(true));
    expect(result.current.activity).toBe("Still working");
  });

  it("keeps a turn the server stored when the stream drops, instead of dropping it", async () => {
    const kept = {
      kind: "turn" as const,
      user: "Draft it",
      replies: ["Partly done."],
      steps: [],
      at: "",
    };
    const transport: ChatTransport = {
      load: vi.fn(async () => ({ id: "t1", title: "Draft", entries: [kept] })),
      async *send() {
        yield { type: "thread", id: "t1", title: "Draft" };
        throw new Error("The connection ended early.");
      },
      stop: vi.fn(async () => {}),
    };
    const { result } = renderHook(() => useChatThread({ transport, loadKey: null }));
    await act(async () => void (await result.current.send("Draft it")));
    expect(result.current.entries).toEqual([kept]);
    // Kept, so neither the banner nor the composer repeats it.
    expect(result.current.chatError).toBeNull();
    expect(result.current.input).toBe("");
  });

  it("drops a turn the server didn't keep, even with earlier turns stored", async () => {
    const earlier = {
      kind: "turn" as const,
      user: "Before",
      replies: ["Done."],
      steps: [],
      at: "",
    };
    const transport: ChatTransport = {
      load: vi.fn(async () => ({ id: "t1", title: "Draft", entries: [earlier] })),
      async *send() {
        yield { type: "thread", id: "t1", title: "Draft" };
        throw new Error("The connection ended early.");
      },
      stop: vi.fn(async () => {}),
    };
    const { result } = renderHook(() => useChatThread({ transport, loadKey: "t1" }));
    await waitFor(() => expect(result.current.entries).toHaveLength(1));
    await act(async () => void (await result.current.send("Draft it")));
    expect(result.current.entries).toEqual([earlier]);
    expect(result.current.input).toBe("Draft it");
    expect(result.current.chatError).toBe("The connection ended early.");
  });

  it("asks the server to stop, then shows the turn as it kept it", async () => {
    const stopped = { kind: "turn" as const, user: "Draft it", replies: [], steps: [], at: "" };
    let release!: () => void;
    const transport: ChatTransport = {
      load: vi.fn(async () => ({ id: "t1", title: "Draft", entries: [stopped] })),
      async *send(_request, signal) {
        yield { type: "thread", id: "t1", title: "Draft" };
        await new Promise<void>((resolve) => {
          release = resolve;
          signal.addEventListener("abort", () => resolve());
        });
        throw new Error("aborted");
      },
      stop: vi.fn(async () => {}),
    };
    const { result } = renderHook(() => useChatThread({ transport, loadKey: null }));
    act(() => void result.current.send("Draft it"));
    await waitFor(() => expect(result.current.threadId).toBe("t1"));
    act(() => result.current.stop());
    release();
    await waitFor(() => expect(transport.stop).toHaveBeenCalledWith("t1"));
    await waitFor(() => expect(result.current.entries).toEqual([stopped]));
  });

  it("is ready at once when there is nothing to load", () => {
    const { transport } = scripted([]);
    const { result } = renderHook(() => useChatThread({ transport, loadKey: "t1" }));
    expect(result.current.loading).toBe(false);
  });

  it("shows Stop for a turn followed after a reload, and a message sent meanwhile waits", async () => {
    const asked = { kind: "turn" as const, user: "Draft it", replies: [], steps: [], at: "" };
    const transport: ChatTransport = {
      load: vi.fn(async () => ({ id: "t1", title: "Draft", running: true, entries: [asked] })),
      async *send() {},
      stop: vi.fn(async () => {}),
    };
    const { result } = renderHook(() => useChatThread({ transport, loadKey: "t1" }));
    await waitFor(() => expect(result.current.status).toBe("following"));
    expect(result.current).toMatchObject({ running: true, canStop: true, canSend: false });
    // Sending now does nothing on its own; the composer queues instead (AssistantChat).
    expect(await result.current.send("Next")).toBe(false);
  });

  it("holds the queue after a followed turn that ended stopped or failed", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const asked = { kind: "turn" as const, user: "Draft it", replies: [], steps: [], at: "" };
    const views = [
      { id: "t1", title: "Draft", running: true, entries: [asked] },
      {
        id: "t1",
        title: "Draft",
        running: false,
        entries: [{ ...asked, status: "failed" as const }],
      },
    ];
    const sent: string[] = [];
    const afterTurn = vi.fn();
    const transport: ChatTransport = {
      load: vi.fn(async () => views.shift() ?? null),
      async *send(request) {
        sent.push(request.text);
      },
    };
    const { result } = renderHook(() => useChatThread({ transport, loadKey: "t1", afterTurn }));
    await waitFor(() => expect(result.current.status).toBe("following"));
    act(() => void result.current.enqueue("Then this"));
    await act(() => vi.advanceTimersByTimeAsync(FOLLOW_INTERVAL_MS));
    await waitFor(() => expect(result.current.running).toBe(false));
    expect(afterTurn).toHaveBeenCalledWith(expect.objectContaining({ ended: "failed" }));
    expect(result.current.queueHeld).toBe(true);
    expect(sent).toEqual([]);
    vi.useRealTimers();
  });

  it("ends a rejoined turn that the server stopped as stopped, and reloads", async () => {
    const asked = { kind: "turn" as const, user: "Draft it", replies: [], steps: [], at: "" };
    const views = [
      { id: "t1", title: "Draft", running: true, entries: [asked] },
      { id: "t1", title: "Draft", entries: [{ ...asked, status: "stopped" as const }] },
    ];
    const afterTurn = vi.fn();
    const onTurnStart = vi.fn();
    const transport: ChatTransport = {
      load: vi.fn(async () => views.shift() ?? null),
      async *send() {},
      resume: vi.fn(async () =>
        (async function* () {
          yield { type: "text" as const, delta: "Partly" };
          yield { type: "end" as const, reason: "stopped" as const };
        })(),
      ),
    };
    const { result } = renderHook(() =>
      useChatThread({ transport, loadKey: "t1", afterTurn, onTurnStart }),
    );
    await waitFor(() => expect(afterTurn).toHaveBeenCalledOnce());
    expect(afterTurn).toHaveBeenCalledWith(
      expect.objectContaining({ ended: "stopped", stored: true, reload: true }),
    );
    // The host resets its record of the turn for a rejoined one too.
    expect(onTurnStart).toHaveBeenCalledOnce();
    expect(result.current.entries).toEqual([{ ...asked, status: "stopped" }]);
    expect(result.current.queueHeld).toBe(true);
  });

  it("keeps what was typed during a turn: a failure doesn't overwrite it, a send doesn't clear it", async () => {
    let fail!: () => void;
    const transport: ChatTransport = {
      async *send() {
        await new Promise<void>((resolve) => (fail = resolve));
        throw new Error("Failed");
      },
    };
    const { result } = renderHook(() => useChatThread({ transport, loadKey: null }));
    act(() => result.current.setInput("Half a thought"));
    // A programmatic send (a starter, Fix with AI) leaves the composer alone.
    act(() => void result.current.send("Fix it"));
    expect(result.current.input).toBe("Half a thought");
    await act(async () => fail());
    await waitFor(() => expect(result.current.running).toBe(false));
    expect(result.current.input).toBe("Half a thought");
    expect(result.current.chatError).toBe("Failed");
  });

  it("starts one turn for two sends in one tick", async () => {
    const { transport, sent } = scripted([[{ type: "done" }], [{ type: "done" }]]);
    const { result } = renderHook(() => useChatThread({ transport, loadKey: null }));
    act(() => {
      void result.current.send("One");
      void result.current.send("Two");
    });
    expect(result.current.entries).toHaveLength(1);
    expect(sent).toEqual(["One"]);
  });

  it("waits for a new chat's id before Stop can reach the server", async () => {
    let release!: () => void;
    const transport: ChatTransport = {
      load: vi.fn(async () => null),
      async *send(_request, signal) {
        await new Promise<void>((resolve) => (release = resolve));
        yield { type: "thread", id: "t1", title: "New" };
        await new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve()));
        throw new Error("aborted");
      },
      stop: vi.fn(async () => {}),
    };
    const { result } = renderHook(() => useChatThread({ transport, loadKey: null }));
    act(() => void result.current.send("Hi"));
    await waitFor(() => expect(result.current.running).toBe(true));
    expect(result.current.canStop).toBe(false);
    act(() => result.current.stop());
    expect(transport.stop).not.toHaveBeenCalled();
    await act(async () => release());
    await waitFor(() => expect(result.current.canStop).toBe(true));
    act(() => result.current.stop());
    await waitFor(() => expect(transport.stop).toHaveBeenCalledWith("t1"));
    await waitFor(() => expect(result.current.running).toBe(false));
  });
});

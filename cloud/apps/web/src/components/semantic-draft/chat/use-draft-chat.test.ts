// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import type { DraftState } from "@/lib/semantic-draft/draft-state";
import { useDraftChat } from "./use-draft-chat";

const state = { deploymentDraftId: "draft-a", draft: { datasets: [] } } as unknown as DraftState;
function model(overrides: Partial<{ readOnly: boolean }> = {}) {
  return {
    state,
    setState: vi.fn(),
    busy: false,
    setBusy: vi.fn(),
    readOnly: false,
    reload: vi.fn(async () => {}),
    runChecks: vi.fn(async () => {}),
    ...overrides,
  };
}
function reply(events: unknown[]) {
  return new Response(events.map((event) => JSON.stringify(event)).join("\n"), {
    headers: { "content-type": "application/x-ndjson" },
  });
}
const stored = (user: string) => ({
  type: "done",
  entry: { kind: "turn", user, replies: ["Done."], steps: [], at: "2026-10-18T00:00:00.000Z" },
});
const thread = (entries: unknown[] = []) =>
  Response.json({
    thread: {
      id: "11111111-1111-4111-8111-111111111111",
      kind: "draft",
      title: "Draft chat",
      lastActivityAt: "2026-10-18T00:00:00.000Z",
      handoffDraft: null,
      entries,
      context: {
        tokens: 4200,
        window: 1_000_000,
        autoCompactAt: 300_000,
        compactions: 0,
        canCompact: true,
      },
    },
  });

/** Answers the stored-thread load, then each chat request with the given events. */
function serve(...turns: unknown[][]) {
  return vi.spyOn(globalThis, "fetch").mockImplementation(async (url) => {
    if (String(url).startsWith("/api/assistant/threads")) return thread();
    return reply(turns.shift() ?? []);
  });
}

async function mounted(input: ReturnType<typeof model>) {
  const hook = renderHook(() => useDraftChat(input));
  await waitFor(() => expect(hook.result.current.loading).toBe(false));
  return hook;
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("stored draft chat", () => {
  it("opens the member's chat in the selected draft with its context", async () => {
    const fetch = serve();
    const { result } = await mounted(model());
    const [url, init] = fetch.mock.calls[0]!;
    expect(url).toBe("/api/assistant/threads");
    expect(init?.headers).toMatchObject({ "x-hypequery-draft-id": "draft-a" });
    expect(result.current.context.tokens).toBe(4200);
    expect(result.current.threadId).toBe("11111111-1111-4111-8111-111111111111");
  });

  it("frees the chat before a slow recheck finishes", async () => {
    serve([
      { type: "draft", contract: { datasets: [] }, revision: 2 },
      stored("Please fix the validation errors in this draft."),
    ]);
    const input = model();
    input.runChecks.mockImplementation(() => new Promise<void>(() => {}));
    const { result } = await mounted(input);
    await act(() => result.current.send("Fix it", { recheck: true }));
    expect(input.runChecks).toHaveBeenCalled();
    expect(input.setBusy.mock.calls.at(-1)).toEqual([false]);
  });

  it("sends only the message, then reloads the draft and runs full checks", async () => {
    const fetch = serve([
      { type: "draft", contract: { datasets: [] }, revision: 2 },
      { type: "usage", contextTokens: 9000 },
      stored("Please fix the validation errors in this draft."),
    ]);
    const input = model();
    const order: string[] = [];
    input.reload.mockImplementation(async () => void order.push("reload"));
    input.runChecks.mockImplementation(async () => void order.push("checks"));
    const { result } = await mounted(input);
    await act(() =>
      result.current.send("Fix unknown column amount", {
        recheck: true,
        displayText: "Please fix the validation errors in this draft.",
      }),
    );
    const [url, init] = fetch.mock.calls[1]!;
    expect(url).toBe("/api/semantic-draft/chat");
    expect(init?.headers).toMatchObject({ "x-hypequery-draft-id": "draft-a" });
    expect(JSON.parse(init!.body as string)).toEqual({
      message: "Fix unknown column amount",
      displayText: "Please fix the validation errors in this draft.",
      approval: "ask",
    });
    expect(order).toEqual(["reload", "checks"]);
    expect(input.setBusy.mock.calls).toEqual([[true], [false]]);
    expect(result.current.entries).toMatchObject([
      { kind: "turn", user: "Please fix the validation errors in this draft." },
    ]);
    expect(result.current.context.tokens).toBe(9000);
  });

  it("runs checks only after staged fixes are applied, and sends @mentions", async () => {
    const fetch = serve([
      { type: "staged", contract: { datasets: [] } },
      {
        type: "done",
        entry: {
          kind: "turn",
          user: "Fix",
          replies: [],
          steps: [],
          mentions: ["orders"],
          changes: { before: { datasets: [] }, after: { datasets: [] }, status: "pending" },
          at: "x",
        },
      },
    ]);
    fetch.mockImplementation(async (url, init) => {
      if (String(url).endsWith("/changes"))
        return Response.json({ thread: { id: "t", entries: [], context: {} } });
      if (String(url).startsWith("/api/assistant/threads") && !init?.method) return thread();
      return reply([
        { type: "staged", contract: { datasets: [] } },
        { type: "done", entry: { kind: "turn", user: "Fix", replies: [], steps: [], at: "x" } },
      ]);
    });
    const input = model();
    const { result } = await mounted(input);
    await act(() => result.current.send("Fix @orders", { recheck: true, mentions: ["orders"] }));
    expect(JSON.parse(fetch.mock.calls[1]![1]!.body as string).mentions).toEqual(["orders"]);
    expect(input.runChecks).not.toHaveBeenCalled();
    await act(() => result.current.decide(0, { action: "apply", reject: ["k"] }));
    const [url, init] = fetch.mock.calls.at(-1)!;
    expect(url).toBe("/api/assistant/threads/11111111-1111-4111-8111-111111111111/changes");
    expect(JSON.parse(init!.body as string)).toEqual({ entry: 0, action: "apply", reject: ["k"] });
    // Applying reloads the draft so its checks and identity are fresh.
    expect(input.reload).toHaveBeenCalledOnce();
  });

  it("reruns checks even when the assistant explains the issue without changing the draft", async () => {
    serve([stored("Fix checks")]);
    const input = model();
    const { result } = await mounted(input);
    await act(() => result.current.send("Fix checks", { recheck: true }));
    expect(input.reload).not.toHaveBeenCalled();
    expect(input.runChecks).toHaveBeenCalledOnce();
  });

  it("still runs the checks a turn asked for when another message was refused meanwhile", async () => {
    let finish = () => {};
    const held = new Promise<void>((resolve) => (finish = resolve));
    vi.spyOn(globalThis, "fetch").mockImplementation(async (url) => {
      if (String(url).startsWith("/api/assistant/threads")) return thread();
      await held;
      return reply([stored("Fix it")]);
    });
    const input = model();
    const { result } = await mounted(input);
    let turn: Promise<boolean>;
    act(() => {
      turn = result.current.send("Fix it", { recheck: true });
    });
    await act(async () => expect(await result.current.send("And this")).toBe(false));
    finish();
    await act(async () => expect(await turn).toBe(true));
    expect(input.runChecks).toHaveBeenCalledTimes(1);
  });

  it("drops an unfinished turn and gives the message back", async () => {
    serve([{ type: "error", message: "Unavailable" }]);
    const input = model();
    const { result } = await mounted(input);
    await act(() => result.current.send("Fix checks", { recheck: true }));
    expect(input.runChecks).not.toHaveBeenCalled();
    expect(input.setBusy).toHaveBeenLastCalledWith(false);
    expect(result.current.entries).toEqual([]);
    expect(result.current.input).toBe("Fix checks");
    expect(result.current.chatError).toBe("Unavailable");
  });

  it("marks where earlier messages were summarized before the turn", async () => {
    serve([{ type: "compacted", contextTokens: 3000 }, stored("Next")]);
    const { result } = await mounted(model());
    await act(() => result.current.send("Next"));
    expect(result.current.entries.map((entry) => entry.kind)).toEqual(["compaction", "turn"]);
    expect(result.current.context).toMatchObject({ tokens: 3000, compactions: 1 });
  });

  it("keeps normal chat turns from triggering execution checks", async () => {
    serve([stored("Improve the descriptions")]);
    const input = model();
    const { result } = await mounted(input);
    await act(() => result.current.send("Improve the descriptions"));
    expect(input.runChecks).not.toHaveBeenCalled();
  });

  it("waits for a draft that loads after mount before a turn can start", async () => {
    const fetch = serve([stored("Arrived")]);
    const input = model();
    const hook = renderHook(
      ({ ready }) => useDraftChat({ ...input, state: ready ? state : null }),
      {
        initialProps: { ready: false },
      },
    );
    expect(hook.result.current.loading).toBe(false);
    hook.rerender({ ready: true });
    // The stored chat is still on its way, so a handoff can't race it.
    expect(hook.result.current.loading).toBe(true);
    expect(await hook.result.current.send("Too early")).toBe(false);
    await waitFor(() => expect(hook.result.current.loading).toBe(false));
    await act(() => hook.result.current.send("Arrived"));
    expect(hook.result.current.entries).toMatchObject([{ kind: "turn", user: "Arrived" }]);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("decides a new proposal by its stored place after a correction was added elsewhere", async () => {
    const turn = (user: string) => ({ kind: "turn", user, replies: [], steps: [], at: "x" });
    let entries: unknown[] = [];
    const fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async (url) => {
      if (String(url).startsWith("/api/assistant/threads")) return thread(entries);
      return reply([{ type: "done", entry: turn("Next") }]);
    });
    const { result } = await mounted(model());
    entries = [turn("Fix from a flagged answer")];
    await act(() => result.current.refresh());
    await act(() => result.current.send("Next"));
    expect(result.current.entries).toHaveLength(2);
    await act(() => result.current.decide(1, { action: "apply" }));
    const changes = fetch.mock.calls.find(([url]) => String(url).endsWith("/changes"))!;
    expect(JSON.parse(changes[1]!.body as string)).toEqual({ entry: 1, action: "apply" });
  });

  it("shows only the newest refresh, and queues what is sent meanwhile", async () => {
    const turn = (user: string) => ({ kind: "turn", user, replies: [], steps: [], at: "x" });
    const answers: ((response: Response) => void)[] = [];
    let slow = false;
    const sent = vi.fn();
    vi.spyOn(globalThis, "fetch").mockImplementation(async (url) => {
      if (!String(url).startsWith("/api/assistant/threads")) {
        sent();
        return reply([stored("Later")]);
      }
      return slow ? new Promise<Response>((resolve) => answers.push(resolve)) : thread();
    });
    const { result } = await mounted(model());
    slow = true;
    act(() => {
      void result.current.refresh();
    });
    act(() => {
      void result.current.refresh();
    });
    expect(result.current).toMatchObject({ refreshing: true, canSend: false });
    act(() => void result.current.enqueue("Later"));
    // The older answer comes back first and changes nothing.
    await act(async () => answers[0]!(thread([turn("Applied")])));
    expect(result.current.entries).toEqual([]);
    expect(result.current.refreshing).toBe(true);
    expect(sent).not.toHaveBeenCalled();
    await act(async () => answers[1]!(thread([turn("Undone")])));
    await waitFor(() => expect(sent).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(result.current.running).toBe(false));
    expect(result.current.entries).toMatchObject([{ user: "Undone" }, { user: "Later" }]);
  });

  it("refreshes after the running turn, which it leaves alone", async () => {
    let finish = () => {};
    const held = new Promise<void>((resolve) => (finish = resolve));
    const loads = vi.fn();
    vi.spyOn(globalThis, "fetch").mockImplementation(async (url) => {
      if (String(url).startsWith("/api/assistant/threads")) {
        loads();
        return thread();
      }
      await held;
      return reply([stored("Fix it")]);
    });
    const { result } = await mounted(model());
    let turn: Promise<boolean>;
    act(() => {
      turn = result.current.send("Fix it");
    });
    await act(() => result.current.refresh());
    expect(loads).toHaveBeenCalledTimes(1);
    expect(result.current.entries).toHaveLength(1);
    finish();
    await act(async () => expect(await turn).toBe(true));
    expect(loads).toHaveBeenCalledTimes(2);
  });

  it("does not send requests from read-only drafts", async () => {
    const fetch = serve();
    const { result } = await mounted(model({ readOnly: true }));
    await act(() => result.current.send("Fix checks", { recheck: true }));
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});

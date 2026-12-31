// @vitest-environment jsdom
import { act, cleanup, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { EmbedClient } from "./client";
import { EmbedChat } from "./components";
import { EmbedProvider } from "./context";
import {
  useAnswerData,
  useChatThreads,
  useDashboards,
  useEmbedChat,
  useEmbedDashboard,
  useThreads,
  usageLimitText,
  turnsOf,
} from "./hooks";
import { ThreadList } from "./ui/thread-list";
import { FOLLOW_INTERVAL_MS } from "./ui/chat-thread-model";
import { EMBED_USAGE_LIMIT_CODE, EmbedRequestError, type HostEvent } from "./protocol";

afterEach(cleanup);
// jsdom has no layout; the conversation scrolls to its end on load.
Element.prototype.scrollTo = () => undefined;

const today = new Date().toISOString();
const analysis = {
  id: "a1",
  revision: 3,
  sharedAt: null,
  document: { version: 1, title: "Carriers", tiles: [], filters: [] },
};

/** A client with only what each hook calls; tests override the parts they need. */
function fakeClient(overrides: Record<string, unknown> = {}) {
  return {
    threadList: vi.fn(async () => ({
      threads: [{ id: "t1", title: "Revenue", lastActivityAt: today }],
      retentionDays: 30,
    })),
    deleteThread: vi.fn(async () => undefined),
    getThread: vi.fn(async (id: string) => ({
      id,
      title: "Revenue",
      items: [
        { kind: "user", text: "Revenue by month?" },
        { kind: "assistant", text: "Here it is." },
      ],
    })),
    createThread: vi.fn(async () => ({ id: "t9", title: "New chat", lastActivityAt: today })),
    sendMessage: vi.fn(async function* () {
      yield { type: "text", delta: "Forty." };
      yield { type: "done" };
    }),
    getUsage: vi.fn(async () => null),
    getCatalog: vi.fn(async () => ({
      datasets: [],
      permissions: { starterPrompts: [], allowExport: false, showQuery: true },
    })),
    runQuery: vi.fn(async () => [{ carrier: "DHL", days: 4 }]),
    listDashboards: vi.fn(async (scope: string) => [
      { id: scope, title: scope, tileCount: 1, updatedAt: today, mine: true },
    ]),
    getDashboard: vi.fn(async () => analysis),
    saveDashboard: vi.fn(async () => ({ ...analysis, revision: 4 })),
    runDashboardTile: vi.fn(async () => ({ rows: [{ carrier: "DHL" }], notes: [] })),
    identityVersion: 0,
    onIdentityChange: () => () => {},
    ...overrides,
  } as unknown as EmbedClient & Record<string, ReturnType<typeof vi.fn>>;
}

function wrapperFor(client: EmbedClient, onEvent?: (event: HostEvent) => void) {
  function Wrapper({ children }: { children: ReactNode }) {
    return (
      <EmbedProvider client={client} {...(onEvent ? { onEvent } : {})}>
        {children}
      </EmbedProvider>
    );
  }
  return Wrapper;
}

describe("useThreads", () => {
  it("loads the end user's threads and removes one", async () => {
    const client = fakeClient();
    const { result } = renderHook(() => useThreads(), { wrapper: wrapperFor(client) });
    expect(result.current.threads).toBeNull();
    await waitFor(() => expect(result.current.threads).toHaveLength(1));
    await act(() => result.current.remove("t1"));
    expect(client.deleteThread).toHaveBeenCalledWith("t1");
    expect(result.current.threads).toEqual([]);
  });

  it("reports a failed load", async () => {
    const client = fakeClient({
      threadList: vi.fn(async () => Promise.reject(new Error("Nope."))),
    });
    const { result } = renderHook(() => useThreads(), { wrapper: wrapperFor(client) });
    await waitFor(() => expect(result.current.error).toBe("Nope."));
  });
});

describe("turnsOf", () => {
  it("puts a failed query's step in its turn, and skips item kinds it doesn't know", () => {
    const failure = { category: "input-invalid", code: "HQ_FIELD_UNKNOWN" };
    const turns = turnsOf([
      { kind: "user", text: "Revenue?" },
      { kind: "step", label: "A query did not run", ok: false, failure },
      // From a newer server: never drawn as an answer card.
      { kind: "poll", question: "?" } as never,
      { kind: "assistant", text: "That field isn't available." },
    ]);
    expect(turns).toEqual([
      {
        kind: "turn",
        user: "Revenue?",
        replies: ["That field isn't available."],
        steps: [{ label: "A query did not run", ok: false, failure }],
        at: "",
      },
    ]);
  });
});

describe("useEmbedChat", () => {
  it("loads a stored thread as turns", async () => {
    const client = fakeClient();
    const { result } = renderHook(() => useEmbedChat("t1"), { wrapper: wrapperFor(client) });
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(client.getThread).toHaveBeenCalledWith("t1");
    expect(result.current.entries).toHaveLength(1);
  });

  it("creates the thread on the first message and streams the reply", async () => {
    const client = fakeClient();
    const onThread = vi.fn();
    const { result } = renderHook(() => useEmbedChat(null, { onThread }), {
      wrapper: wrapperFor(client),
    });
    await act(async () => {
      await result.current.send("How many shipments?");
    });
    expect(client.createThread).toHaveBeenCalledTimes(1);
    expect(client.sendMessage).toHaveBeenCalledWith(
      "t9",
      "How many shipments?",
      expect.any(AbortSignal),
    );
    expect(onThread).toHaveBeenCalledWith("t9", "New chat");
    await waitFor(() => expect(JSON.stringify(result.current.entries)).toContain("Forty."));
  });

  it("follows a reply still running after a reload, until it ends", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const running = {
      id: "t1",
      title: "Revenue",
      running: true,
      items: [{ kind: "user", text: "Revenue?" }],
    };
    // Opened running, and still running when the chat finds it can't rejoin it.
    const reads = [
      running,
      running,
      {
        id: "t1",
        title: "Revenue",
        items: [
          { kind: "user", text: "Revenue?" },
          { kind: "assistant", text: "Up 4%." },
        ],
      },
    ];
    const client = fakeClient({ getThread: vi.fn(async () => reads.shift()) });
    const { result } = renderHook(() => useEmbedChat("t1"), { wrapper: wrapperFor(client) });
    await waitFor(() => expect(result.current.running).toBe(true));
    expect(result.current.activity).toBe("Still working");
    await act(() => vi.advanceTimersByTimeAsync(FOLLOW_INTERVAL_MS));
    await waitFor(() => expect(result.current.running).toBe(false));
    expect(JSON.stringify(result.current.entries)).toContain("Up 4%.");
    vi.useRealTimers();
  });

  it("rejoins a reply still running after a remount, live", async () => {
    let release!: () => void;
    const client = fakeClient({
      getThread: vi.fn(async () => ({
        id: "t1",
        title: "Revenue",
        running: true,
        items: [{ kind: "user", text: "Revenue?" }],
      })),
      resumeTurn: vi.fn(async () =>
        (async function* () {
          yield { type: "text", delta: "Up 4%" };
          await new Promise<void>((resolve) => (release = resolve));
          yield { type: "done" };
        })(),
      ),
    });
    const { result } = renderHook(() => useEmbedChat("t1"), { wrapper: wrapperFor(client) });
    await waitFor(() => expect(result.current.streaming).toBe("Up 4%"));
    expect(client.resumeTurn).toHaveBeenCalledWith("t1", expect.any(AbortSignal));
    await act(async () => release());
    await waitFor(() => expect(result.current.running).toBe(false));
    expect(JSON.stringify(result.current.entries)).toContain("Up 4%");
  });

  it("stops the reply on the server, in the thread a first message created", async () => {
    let release!: () => void;
    const client = fakeClient({
      sendMessage: vi.fn(async function* (_id: string, _text: string, signal: AbortSignal) {
        yield { type: "text", delta: "Work" };
        await new Promise<void>((resolve) => {
          release = resolve;
          signal.addEventListener("abort", () => resolve());
        });
        throw new Error("aborted");
      }),
      stopTurn: vi.fn(async () => true),
    });
    const { result } = renderHook(() => useEmbedChat(null), { wrapper: wrapperFor(client) });
    act(() => void result.current.send("How many shipments?"));
    await waitFor(() => expect(result.current.streaming).toBe("Work"));
    act(() => result.current.stop());
    release();
    await waitFor(() => expect(client.stopTurn).toHaveBeenCalledWith("t9"));
  });

  it("turns a usage-limit refusal into a host event and the chat's message", async () => {
    const client = fakeClient({
      sendMessage: vi.fn(async function* () {
        throw new EmbedRequestError(429, EMBED_USAGE_LIMIT_CODE, "Limit reached.", {
          limit: "user-messages",
        });
      }),
    });
    const onEvent = vi.fn();
    const { result } = renderHook(() => useEmbedChat("t1"), {
      wrapper: wrapperFor(client, onEvent),
    });
    await waitFor(() => expect(result.current.loading).toBe(false));
    await act(async () => {
      await result.current.send("One more?");
    });
    expect(onEvent).toHaveBeenCalledWith(
      expect.objectContaining({ type: "usageLimit", limit: "user-messages" }),
    );
    await waitFor(() =>
      expect(result.current.chatError).toBe(
        "You've used today's questions. They're back tomorrow.",
      ),
    );
  });
});

describe("useAnswerData", () => {
  it("runs the answer's query through the client", async () => {
    const client = fakeClient();
    const answer = { dataset: "shipments", query: { measures: ["days"], dimensions: ["carrier"] } };
    const { result } = renderHook(() => useAnswerData(answer as never), {
      wrapper: wrapperFor(client),
    });
    await waitFor(() => expect(result.current.rows).toEqual([{ carrier: "DHL", days: 4 }]));
    expect(client.runQuery).toHaveBeenCalledWith(
      "shipments",
      answer.query,
      expect.any(AbortSignal),
    );
  });
});

describe("useDashboards", () => {
  it("lists the scope asked for, and reloads on a new scope", async () => {
    const client = fakeClient();
    const { result, rerender } = renderHook(({ scope }) => useDashboards(scope), {
      wrapper: wrapperFor(client),
      initialProps: { scope: "mine" as "mine" | "shared" },
    });
    expect(result.current.loading).toBe(true);
    await waitFor(() => expect(result.current.dashboards?.[0]?.id).toBe("mine"));
    rerender({ scope: "shared" });
    await waitFor(() => expect(result.current.dashboards?.[0]?.id).toBe("shared"));
  });
});

describe("useEmbedDashboard", () => {
  it("loads a dashboard, saves with its revision and tells the host", async () => {
    const client = fakeClient();
    const onEvent = vi.fn();
    const { result } = renderHook(() => useEmbedDashboard("a1"), {
      wrapper: wrapperFor(client, onEvent),
    });
    await waitFor(() => expect(result.current.status).toBe("ready"));
    await act(async () => {
      await result.current.save(analysis.document as never);
    });
    expect(client.saveDashboard).toHaveBeenCalledWith("a1", analysis.document, 3);
    expect(result.current.dashboard?.revision).toBe(4);
    expect(onEvent).toHaveBeenCalledWith({
      type: "dashboardSaved",
      dashboardId: "a1",
      revision: 4,
    });
  });

  it("says when a dashboard is missing", async () => {
    const client = fakeClient({
      getDashboard: vi.fn(async () =>
        Promise.reject(new EmbedRequestError(404, "HQ_CLOUD_NOT_FOUND", "Not found.")),
      ),
    });
    const { result } = renderHook(() => useEmbedDashboard("gone"), { wrapper: wrapperFor(client) });
    await waitFor(() => expect(result.current.status).toBe("not-found"));
  });

  it("marks a save over someone else's change as stale", async () => {
    const client = fakeClient({
      saveDashboard: vi.fn(async () =>
        Promise.reject(new EmbedRequestError(409, "HQ_CLOUD_DASHBOARD_STALE", "Changed.")),
      ),
    });
    const { result } = renderHook(() => useEmbedDashboard("a1"), { wrapper: wrapperFor(client) });
    await waitFor(() => expect(result.current.status).toBe("ready"));
    await act(async () => {
      await result.current.save(analysis.document as never);
    });
    expect(result.current.actionError).toEqual({ message: "Changed.", stale: true });
    expect(result.current.dashboard?.revision).toBe(3);
  });
});

describe("useEmbedDashboard", () => {
  it("runs a saved tile for a custom renderer", async () => {
    const client = fakeClient();
    const { result } = renderHook(() => useEmbedDashboard("a1"), {
      wrapper: wrapperFor(client),
    });
    await waitFor(() => expect(result.current.status).toBe("ready"));
    await expect(result.current.runTile("tile-1", { refreshedAt: 42 })).resolves.toEqual({
      rows: [{ carrier: "DHL" }],
      notes: [],
    });
    expect(client.runDashboardTile).toHaveBeenCalledWith(
      "a1",
      "tile-1",
      { refreshedAt: 42 },
      undefined,
    );
  });
});

describe("useEmbedDashboard with page filters", () => {
  it("narrows a custom renderer's tile by the provider's page filters, as <Dashboard> does", async () => {
    const client = fakeClient();
    const pageFilters = [
      {
        kind: "comparison" as const,
        operator: "eq" as const,
        left: { kind: "reference" as const, name: "account" },
        right: { kind: "literal" as const, value: "acme" },
      },
    ];
    const { result } = renderHook(() => useEmbedDashboard("a1"), {
      wrapper: ({ children }: { children: ReactNode }) => (
        <EmbedProvider client={client} pageFilters={pageFilters}>
          {children}
        </EmbedProvider>
      ),
    });
    await waitFor(() => expect(result.current.status).toBe("ready"));
    await result.current.runTile("tile-1", { refreshedAt: 42 });
    expect(client.runDashboardTile).toHaveBeenLastCalledWith(
      "a1",
      "tile-1",
      { pageFilters, refreshedAt: 42 },
      undefined,
    );
    // A caller that sends its own keeps them.
    await result.current.runTile("tile-1", { pageFilters: [] });
    expect(client.runDashboardTile).toHaveBeenLastCalledWith(
      "a1",
      "tile-1",
      { pageFilters: [] },
      undefined,
    );
  });
});

describe("usageLimitText", () => {
  it("says whose limit it is and when it's back", () => {
    const now = new Date("2026-11-14T20:00:00Z");
    const resetsAt = "2026-11-15T00:00:00Z";
    expect(usageLimitText({ limit: "tenant-messages", resetsAt }, now)).toMatch(
      /^Your team has used today's questions\. They're back at .+ \(in 4 hours\)\.$/,
    );
    expect(usageLimitText({ limit: "tenant-tokens", message: "Monthly cap." }, now)).toBe(
      "Monthly cap.",
    );
  });
});

describe("useChatThreads", () => {
  /** A host's own layout: the list in one place, the chat in another. */
  function HostLayout({ onThreadChange }: { onThreadChange: (id: string | null) => void }) {
    const threads = useChatThreads({ onThreadChange });
    return (
      <div>
        <header>
          <h1>{threads.title}</h1>
          <button type="button" onClick={threads.startNew}>
            Host new chat
          </button>
        </header>
        <aside aria-label="Host sidebar">
          <ThreadList {...threads.listProps} footer="Kept 90 days." />
        </aside>
        <main aria-label="Host chat">
          <EmbedChat key={threads.chatKey} {...threads.chatProps} title="Ask the data" />
        </main>
      </div>
    );
  }

  it("lets a host place the thread list and the chat separately", async () => {
    const client = fakeClient();
    const onThreadChange = vi.fn();
    render(
      <EmbedProvider client={client}>
        <HostLayout onThreadChange={onThreadChange} />
      </EmbedProvider>,
    );
    const sidebar = screen.getByRole("complementary", { name: "Host sidebar" });
    const chat = screen.getByRole("main", { name: "Host chat" });

    // Picking in the list opens the thread in the chat.
    await userEvent.click(await within(sidebar).findByRole("button", { name: "Revenue" }));
    expect(await within(chat).findByText("Here it is.")).toBeTruthy();
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Revenue");
    expect(onThreadChange).toHaveBeenLastCalledWith("t1");

    // The host's own control starts a new chat; its first message creates the
    // thread, which keeps streaming in place and appears in the list.
    await userEvent.click(screen.getByRole("button", { name: "Host new chat" }));
    expect(onThreadChange).toHaveBeenLastCalledWith(null);
    await userEvent.type(within(chat).getByRole("textbox"), "How many shipments?{Enter}");
    expect(await within(chat).findByText("Forty.")).toBeTruthy();
    expect(onThreadChange).toHaveBeenLastCalledWith("t9");
    expect(client.getThread).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(client.threadList).toHaveBeenCalledTimes(2));
  });

  it("opens the thread a host controls", async () => {
    const client = fakeClient();
    const { result, rerender } = renderHook(({ id }) => useChatThreads({ threadId: id }), {
      wrapper: wrapperFor(client),
      initialProps: { id: null as string | null },
    });
    const first = result.current.chatKey;
    rerender({ id: "t1" });
    expect(result.current.activeId).toBe("t1");
    expect(result.current.chatProps.threadId).toBe("t1");
    expect(result.current.chatKey).not.toBe(first);
  });
});

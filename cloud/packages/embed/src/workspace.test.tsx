// @vitest-environment jsdom
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { EmbedClient } from "./client";
import { EmbedProvider } from "./context";
import type { ThreadSummary } from "./protocol";
import { EmbedWorkspace } from "./workspace";

afterEach(cleanup);
// jsdom has no layout; the conversation scrolls to its end on load.
Element.prototype.scrollTo = () => undefined;

const today = new Date().toISOString();

function fakeClient(threads: ThreadSummary[]) {
  const items: Record<string, { kind: "user" | "assistant"; text: string }[]> = {
    t1: [
      { kind: "user", text: "Revenue by month?" },
      { kind: "assistant", text: "Here it is." },
    ],
    t2: [
      { kind: "user", text: "Top carriers?" },
      { kind: "assistant", text: "DHL leads." },
    ],
  };
  return {
    threadList: vi.fn(async () => ({ threads, retentionDays: 30 })),
    getCatalog: vi.fn(async () => ({
      datasets: [],
      permissions: { starterPrompts: [], allowExport: false, showQuery: true },
    })),
    getThread: vi.fn(async (id: string) => ({ id, title: id, items: items[id] ?? [] })),
    createThread: vi.fn(async () => {
      const created = { id: "t3", title: "New chat", lastActivityAt: today };
      threads = [created, ...threads];
      return created;
    }),
    deleteThread: vi.fn(async (id: string) => {
      threads = threads.filter((thread) => thread.id !== id);
    }),
    sendMessage: vi.fn(async function* () {
      yield { type: "text", delta: "A new answer." };
      yield { type: "done" };
    }),
    runQuery: vi.fn(async () => []),
    identityVersion: 0,
    onIdentityChange: () => () => {},
  } as unknown as EmbedClient & Record<string, ReturnType<typeof vi.fn>>;
}

const threads = [
  { id: "t1", title: "Revenue by month", lastActivityAt: today },
  { id: "t2", title: "Top carriers", lastActivityAt: today },
];

describe("EmbedWorkspace", () => {
  it("lists recent threads and opens the one picked", async () => {
    const client = fakeClient([...threads]);
    const onThreadChange = vi.fn();
    render(
      <EmbedProvider client={client}>
        <EmbedWorkspace onThreadChange={onThreadChange} />
      </EmbedProvider>,
    );
    const sidebar = screen.getByRole("complementary", { name: "Recent chats" });
    await userEvent.click(await within(sidebar).findByRole("button", { name: "Top carriers" }));
    expect(await screen.findByText("DHL leads.")).toBeTruthy();
    expect(client.getThread).toHaveBeenCalledWith("t2");
    expect(onThreadChange).toHaveBeenCalledWith("t2");
    expect(
      within(sidebar).getByRole("button", { name: "Top carriers" }).getAttribute("aria-current"),
    ).toBe("true");
  });

  it("keeps a new chat open while it gets its id, and lists it", async () => {
    const client = fakeClient([...threads]);
    const onThreadChange = vi.fn();
    render(
      <EmbedProvider client={client}>
        <EmbedWorkspace threadId={null} onThreadChange={onThreadChange} />
      </EmbedProvider>,
    );
    await userEvent.type(await screen.findByRole("textbox"), "How many shipments?{Enter}");
    expect(await screen.findByText("A new answer.")).toBeTruthy();
    expect(onThreadChange).toHaveBeenCalledWith("t3");
    // Not reloaded from the server: the chat that created the thread stays.
    expect(client.getThread).not.toHaveBeenCalled();
    await waitFor(() => expect(client.threadList).toHaveBeenCalledTimes(2));
  });

  it("opens a thread the host sets, and deletes one from the list", async () => {
    const client = fakeClient([...threads]);
    const { rerender } = render(
      <EmbedProvider client={client}>
        <EmbedWorkspace threadId="t1" />
      </EmbedProvider>,
    );
    expect(await screen.findByText("Here it is.")).toBeTruthy();
    rerender(
      <EmbedProvider client={client}>
        <EmbedWorkspace threadId="t2" />
      </EmbedProvider>,
    );
    expect(await screen.findByText("DHL leads.")).toBeTruthy();

    const sidebar = screen.getByRole("complementary", { name: "Recent chats" });
    // The same chat options and confirmation as the app's sidebar (one ThreadList).
    await userEvent.click(
      within(sidebar).getByRole("button", { name: "Options for Revenue by month" }),
    );
    await userEvent.click(await screen.findByRole("button", { name: "Delete" }));
    const confirm = await screen.findByRole("dialog", { name: "Delete chat" });
    await userEvent.click(within(confirm).getByRole("button", { name: "Delete" }));
    await waitFor(() =>
      expect(within(sidebar).queryByRole("button", { name: "Revenue by month" })).toBeNull(),
    );
    expect(client.deleteThread).toHaveBeenCalledWith("t1");
  });
});

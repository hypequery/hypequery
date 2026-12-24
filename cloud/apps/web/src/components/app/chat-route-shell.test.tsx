// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ChatRouteShell, useChatSidebarActions, type ChatSidebarActions } from "./chat-route-shell";
import { CHAT_THREADS_CHANGED } from "@/lib/dashboards/routes";

const push = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push }),
  usePathname: () => window.location.pathname,
  useSearchParams: () => new URLSearchParams(window.location.search),
}));

const THREAD = "7d0c2c1e-3b8a-4f6e-9a51-2c4d6e8f0a1b";
const thread = {
  id: THREAD,
  title: "Weekly revenue",
  lastActivityAt: new Date().toISOString(),
  handoffDraft: null,
};

beforeEach(() => {
  push.mockReset();
  window.history.replaceState(null, "", "/dashboards");
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json({ threads: [thread], hasMore: false })),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("shows dashboards beside the chat sidebar, Dashboards current, and opens chats in the chat route", async () => {
  render(
    <ChatRouteShell chat>
      <p>landing</p>
    </ChatRouteShell>,
  );
  const dashboards = screen.getByRole("link", { name: "Dashboards" });
  expect(dashboards.getAttribute("href")).toBe("/dashboards");
  expect(dashboards.getAttribute("aria-current")).toBe("page");
  expect(screen.getByText("landing")).toBeTruthy();

  await userEvent.click(await screen.findByRole("button", { name: "Weekly revenue" }));
  expect(push).toHaveBeenCalledWith(`/chat?thread=${THREAD}`);
  await userEvent.click(screen.getByRole("button", { name: "New chat" }));
  expect(push).toHaveBeenLastCalledWith("/chat");
});

it("opens with the chats the layout loaded, fetching them again only after a change", async () => {
  render(
    <ChatRouteShell chat initialThreads={[thread]}>
      <p>landing</p>
    </ChatRouteShell>,
  );
  expect(screen.getByRole("button", { name: "Weekly revenue" })).toBeTruthy();
  expect(fetch).not.toHaveBeenCalled();
  act(() => {
    window.dispatchEvent(new Event(CHAT_THREADS_CHANGED));
  });
  expect(fetch).toHaveBeenCalledWith("/api/assistant/threads?limit=30", expect.anything());
});

function OpenInPlace({ actions }: { actions: ChatSidebarActions }) {
  useChatSidebarActions(actions);
  return <p>conversation</p>;
}

it("lets Production's chat open the sidebar's chats in place while it is mounted", async () => {
  window.history.replaceState(null, "", `/chat?thread=${THREAD}`);
  const actions = { onSelect: vi.fn(), onNew: vi.fn(), onDeletedActive: vi.fn() };
  const { rerender } = render(
    <ChatRouteShell chat initialThreads={[thread]}>
      <OpenInPlace actions={actions} />
    </ChatRouteShell>,
  );
  const row = screen.getByRole("button", { name: "Weekly revenue" });
  expect(row.getAttribute("aria-current")).toBe("true");
  expect(screen.getByRole("link", { name: "Dashboards" }).getAttribute("aria-current")).toBeNull();
  await userEvent.click(row);
  await userEvent.click(screen.getByRole("button", { name: "New chat" }));
  expect(actions.onSelect).toHaveBeenCalledWith(THREAD);
  expect(actions.onNew).toHaveBeenCalled();
  expect(push).not.toHaveBeenCalled();

  // Unmounted (e.g. on Dashboards), the sidebar navigates again.
  rerender(
    <ChatRouteShell chat initialThreads={[thread]}>
      <p>landing</p>
    </ChatRouteShell>,
  );
  await userEvent.click(screen.getByRole("button", { name: "New chat" }));
  expect(push).toHaveBeenCalledWith("/chat");
});

it("hides the sidebar on a draft's chat and before anything is published, keeping it mounted", () => {
  window.history.replaceState(null, "", "/chat?draft=draft-a");
  const { rerender } = render(
    <ChatRouteShell chat initialThreads={[thread]}>
      <p>draft chat</p>
    </ChatRouteShell>,
  );
  expect(screen.queryByRole("navigation", { name: "Chats" })).toBeNull();
  expect(screen.getByText("draft chat")).toBeTruthy();

  window.history.replaceState(null, "", "/chat");
  rerender(
    <ChatRouteShell chat published={false} initialThreads={[thread]}>
      <p>nothing published</p>
    </ChatRouteShell>,
  );
  expect(screen.queryByRole("navigation", { name: "Chats" })).toBeNull();

  rerender(
    <ChatRouteShell chat initialThreads={[thread]}>
      <p>production chat</p>
    </ChatRouteShell>,
  );
  expect(screen.getByRole("navigation", { name: "Chats" })).toBeTruthy();
  expect(fetch).not.toHaveBeenCalled();
});

it("shows dashboards alone to members who can't chat", () => {
  render(
    <ChatRouteShell chat={false}>
      <p>landing</p>
    </ChatRouteShell>,
  );
  expect(screen.getByText("landing")).toBeTruthy();
  expect(screen.queryByRole("navigation", { name: "Chats" })).toBeNull();
  expect(fetch).not.toHaveBeenCalled();
});

it("keeps the sidebar on a code-managed project, with Dashboards and no chats to list", () => {
  render(
    <ChatRouteShell chat chats={false}>
      <p>landing</p>
    </ChatRouteShell>,
  );
  expect(screen.getByRole("navigation", { name: "Chats" })).toBeTruthy();
  expect(screen.getByRole("link", { name: "Dashboards" }).getAttribute("aria-current")).toBe(
    "page",
  );
  expect(screen.queryByRole("button", { name: "New chat" })).toBeNull();
  expect(screen.queryByLabelText("Search chats")).toBeNull();
  // The sidebar no longer links the Inbox: it lives in the header.
  expect(screen.queryByRole("link", { name: /Inbox/ })).toBeNull();
  expect(fetch).not.toHaveBeenCalled();
});

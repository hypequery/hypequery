// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useEffect, useSyncExternalStore, type ReactNode } from "react";
import { DashboardWithChat } from "./dashboard-with-chat";

/** The address as Next's hooks read it: pushes and Back included. */
function useLocation() {
  return useSyncExternalStore(
    (change) => {
      window.addEventListener("popstate", change);
      window.addEventListener("test:pushstate", change);
      return () => {
        window.removeEventListener("popstate", change);
        window.removeEventListener("test:pushstate", change);
      };
    },
    () => window.location.href,
  );
}
vi.mock("next/navigation", () => ({
  usePathname: () => new URL(useLocation()).pathname,
  useSearchParams: () => new URL(useLocation()).searchParams,
}));
/** How many times the dashboard view mounted: a remount throws away its editor and saves. */
const mounts = vi.hoisted(() => ({ count: 0 }));
vi.mock("@/components/dashboards/page/dashboard-view", () => ({
  DashboardView: function DashboardView(props: {
    headerActions?: ReactNode;
    chatHref?: string;
    initial: { revision?: number };
    revision?: number;
  }) {
    useEffect(() => {
      mounts.count += 1;
    }, []);
    return (
      <div
        data-testid="dashboard"
        data-chat={props.chatHref}
        data-revision={props.initial.revision ?? ""}
        data-host-revision={props.revision ?? ""}
      >
        {props.headerActions}
      </div>
    );
  },
}));
/** The chat's `hostDashboard.onChange`, as the conversation last got it. */
const host = vi.hoisted(() => ({ onChange: null as ((revision: number | null) => void) | null }));
vi.mock("@/components/assistant/published/published-conversation", () => ({
  PublishedConversation: (props: {
    threadId: string | null;
    hostDashboard?: { id: string; onChange: (revision: number | null) => void };
  }) => {
    host.onChange = props.hostDashboard?.onChange ?? null;
    return (
      <div data-testid="conversation" data-thread={props.threadId ?? ""}>
        {props.hostDashboard?.id}
      </div>
    );
  },
}));
const client = vi.hoisted(() => ({ readDashboardView: vi.fn() }));
vi.mock("@/lib/dashboards/client", () => client);

const pushState = window.history.pushState.bind(window.history);
beforeEach(() => {
  window.history.replaceState(null, "", `/dashboards/7d0c2c1e-3b8a-4f6e-9a51-2c4d6e8f0a1b`);
  vi.spyOn(window.history, "pushState").mockImplementation((...args) => {
    pushState(...args);
    window.dispatchEvent(new Event("test:pushstate"));
  });
});

const ID = "7d0c2c1e-3b8a-4f6e-9a51-2c4d6e8f0a1b";
const THREAD = "0b9e8d7c-6a5f-4e3d-8c2b-1a0f9e8d7c6b";
const props = {
  initial: { id: ID, mine: true, homeThreadId: THREAD } as never,
  catalog: [],
  chat: true,
};

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const chatData = {
  published: true,
  starters: [],
  summary: null,
  drafts: [],
  datasets: [],
  datasetNotes: {},
  modelHidden: false,
  assistantUnavailable: null,
};

it("opens the chat in place on the left, with the chat's address, and Back closes it", async () => {
  render(<DashboardWithChat {...props} canEdit chatData={chatData} />);
  const dashboard = screen.getByTestId("dashboard");
  fireEvent.click(editLink()!);
  expect(window.location.pathname + window.location.search).toBe(
    `/chat?thread=${THREAD}&dashboard=${ID}`,
  );
  const conversation = screen.getByTestId("conversation");
  expect(conversation.getAttribute("data-thread")).toBe(THREAD);
  // Chat first, then the same dashboard, not drawn again.
  expect(conversation.compareDocumentPosition(dashboard) & Node.DOCUMENT_POSITION_FOLLOWING).toBe(
    Node.DOCUMENT_POSITION_FOLLOWING,
  );
  expect(screen.getByTestId("dashboard")).toBe(dashboard);
  expect(editLink()).toBeNull();
  await act(async () => {
    window.history.back();
    await new Promise((resolve) => window.addEventListener("popstate", resolve, { once: true }));
  });
  expect(window.location.pathname).toBe(`/dashboards/${ID}`);
  expect(screen.queryByTestId("conversation")).toBeNull();
  expect(screen.getByTestId("dashboard")).toBe(dashboard);
});

it("closes the chat from its header, and leaves a new-tab click to the browser", () => {
  render(<DashboardWithChat {...props} canEdit chatData={chatData} />);
  const modified = new MouseEvent("click", { bubbles: true, cancelable: true, metaKey: true });
  editLink()!.dispatchEvent(modified);
  expect(window.location.pathname).toBe(`/dashboards/${ID}`);
  fireEvent.click(editLink()!);
  expect(screen.getByTestId("conversation")).toBeTruthy();
  vi.spyOn(window.history, "back").mockImplementation(() => {
    window.history.replaceState(null, "", `/dashboards/${ID}`);
    window.dispatchEvent(new Event("test:pushstate"));
  });
  fireEvent.click(screen.getByRole("button", { name: "Close chat" }));
  expect(screen.queryByTestId("conversation")).toBeNull();
});

it("opens a link to the chat's address with the chat already open", () => {
  window.history.replaceState(null, "", `/chat?thread=${THREAD}&dashboard=${ID}`);
  render(<DashboardWithChat {...props} canEdit chatData={chatData} />);
  expect(screen.getByTestId("conversation").textContent).toBe(ID);
});

const editLink = () => screen.queryByRole("link", { name: "Edit with chat" });

it("edits with chat in the dashboard's own chat, the dashboard open beside it", () => {
  render(<DashboardWithChat {...props} canEdit />);
  expect(editLink()?.getAttribute("href")).toBe(`/chat?thread=${THREAD}&dashboard=${ID}`);
});

it("starts a chat on the dashboard when no chat made it", () => {
  render(<DashboardWithChat {...props} initial={{ id: ID, mine: true } as never} canEdit />);
  expect(editLink()?.getAttribute("href")).toBe(`/chat?dashboard=${ID}`);
});

it("offers no chat to a role that can't edit, or where the project has no chat", () => {
  render(<DashboardWithChat {...props} canEdit={false} />);
  expect(editLink()).toBeNull();
  cleanup();
  render(<DashboardWithChat {...props} chat={false} canEdit />);
  expect(editLink()).toBeNull();
});

it("offers no chat on a dashboard someone else shared", () => {
  render(<DashboardWithChat {...props} initial={{ id: ID, mine: false } as never} canEdit />);
  expect(editLink()).toBeNull();
});

it("colours the dashboard with the project's theme", () => {
  const { container } = render(
    <DashboardWithChat {...props} canEdit={false} theme={{ palette: "forest", custom: null }} />,
  );
  const scope = container.querySelector("[data-dashboard-theme]");
  expect(scope?.className).toBe("contents");
  expect(scope?.querySelector("style")?.textContent).toContain("--chart-1:#2e7d32;");
});

it("leaves the built-in palette alone without a theme", () => {
  const { container } = render(<DashboardWithChat {...props} canEdit />);
  expect(container.querySelector("style")).toBeNull();
});

it("names only the chat in its bar: the dashboard's header beside it has the title", () => {
  window.history.replaceState(null, "", `/chat?thread=${THREAD}&dashboard=${ID}`);
  render(
    <DashboardWithChat
      {...props}
      initial={{ id: ID, mine: true, title: "Revenue overview" } as never}
      canEdit
      chatData={chatData}
    />,
  );
  const chat = screen.getByRole("region", { name: "Chat" });
  expect(chat.textContent).not.toContain("Revenue overview");
});

it("drops a reload that lands after a newer one", async () => {
  window.history.replaceState(null, "", `/chat?thread=${THREAD}&dashboard=${ID}`);
  const reads: ((revision: number) => void)[] = [];
  client.readDashboardView.mockImplementation(
    () =>
      new Promise((resolve) =>
        reads.push((revision) =>
          resolve({ ok: true, value: { dashboard: { id: ID, mine: true, revision } } }),
        ),
      ),
  );
  render(
    <DashboardWithChat
      {...props}
      initial={{ id: ID, mine: true, revision: 4 } as never}
      canEdit
      chatData={chatData}
    />,
  );
  act(() => {
    host.onChange!(null);
    host.onChange!(null);
  });
  await act(async () => reads[1]!(6));
  expect(screen.getByTestId("dashboard").getAttribute("data-revision")).toBe("6");
  // The first read, from before revision 6, finishes last.
  await act(async () => reads[0]!(5));
  expect(screen.getByTestId("dashboard").getAttribute("data-revision")).toBe("6");
});

it("hands the chat's new revision to the open view instead of remounting it", async () => {
  window.history.replaceState(null, "", `/chat?thread=${THREAD}&dashboard=${ID}`);
  client.readDashboardView.mockResolvedValue({
    ok: true,
    value: { dashboard: { id: ID, mine: true, revision: 7 } },
  });
  render(
    <DashboardWithChat
      {...props}
      initial={{ id: ID, mine: true, revision: 4 } as never}
      canEdit
      chatData={chatData}
    />,
  );
  const before = mounts.count;
  await act(async () => host.onChange!(7));
  expect(screen.getByTestId("dashboard").getAttribute("data-host-revision")).toBe("7");
  expect(mounts.count).toBe(before);
});

it("says when the chat's change didn't load, and tries again", async () => {
  window.history.replaceState(null, "", `/chat?thread=${THREAD}&dashboard=${ID}`);
  client.readDashboardView.mockResolvedValueOnce({ ok: false, status: 503, message: "Busy." });
  render(
    <DashboardWithChat
      {...props}
      initial={{ id: ID, mine: true, revision: 4 } as never}
      canEdit
      chatData={chatData}
    />,
  );
  await act(async () => host.onChange!(5));
  expect(screen.getByRole("alert").textContent).toContain("latest version didn't load");
  expect(screen.getByTestId("dashboard").getAttribute("data-revision")).toBe("4");
  client.readDashboardView.mockResolvedValueOnce({
    ok: true,
    value: { dashboard: { id: ID, mine: true, revision: 5 } },
  });
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "Try again" })));
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.getByTestId("dashboard").getAttribute("data-revision")).toBe("5");
});

it("reopens the chat that last changed the dashboard, not the one it loaded with", async () => {
  const started = "5c1d2e3f-4a5b-4c6d-8e7f-9a0b1c2d3e4f";
  window.history.replaceState(null, "", `/chat?dashboard=${ID}`);
  client.readDashboardView.mockResolvedValue({
    ok: true,
    value: { dashboard: { id: ID, mine: true, revision: 5, homeThreadId: started } },
  });
  render(
    <DashboardWithChat
      {...props}
      initial={{ id: ID, mine: true, revision: 4 } as never}
      canEdit
      chatData={chatData}
    />,
  );
  await act(async () => host.onChange!(5));
  fireEvent.click(screen.getByRole("button", { name: "Close chat" }));
  expect(editLink()?.getAttribute("href")).toBe(`/chat?thread=${started}&dashboard=${ID}`);
});

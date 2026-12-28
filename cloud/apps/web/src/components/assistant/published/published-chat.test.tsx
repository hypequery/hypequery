// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { useEffect, useState, useSyncExternalStore } from "react";
import { PublishedChat } from "./published-chat";

/** The address as Next's hook reads it: pushes, replaces and Back included. */
vi.mock("next/navigation", () => ({
  useSearchParams: () => {
    const search = useSyncExternalStore(
      (change) => {
        window.addEventListener("popstate", change);
        window.addEventListener("test:address", change);
        return () => {
          window.removeEventListener("popstate", change);
          window.removeEventListener("test:address", change);
        };
      },
      () => window.location.search,
    );
    return new URLSearchParams(search);
  },
}));
const sidebar = vi.hoisted(() => ({}) as { onSelect: (id: string) => void });
vi.mock("@/components/app/chat-route-shell", () => ({
  useChatSidebarActions: (actions: typeof sidebar) => {
    sidebar.onSelect = actions.onSelect;
  },
}));
/** The conversation keeps its own panes from what it opened with, and reports them. */
const panes = vi.hoisted(
  () =>
    ({}) as {
      setDashboard: (id: string | null) => void;
      setTrace: (id: string | null) => void;
    },
);
vi.mock("./published-conversation", () => ({
  PublishedConversation: function Conversation(props: {
    threadId: string | null;
    initialDashboard: string | null;
    initialTrace: string | null;
    onDashboardOpen: (id: string | null) => void;
    onTraceOpen: (id: string | null) => void;
  }) {
    const { onDashboardOpen, onTraceOpen } = props;
    const [dashboard, setDashboard] = useState(props.initialDashboard);
    const [trace, setTrace] = useState(props.initialTrace);
    useEffect(() => onTraceOpen(trace), [trace, onTraceOpen]);
    useEffect(() => onDashboardOpen(dashboard), [dashboard, onDashboardOpen]);
    useEffect(() => void Object.assign(panes, { setDashboard, setTrace }), []);
    return <output>{[props.threadId, dashboard, trace].map(String).join(" ")}</output>;
  },
}));

const FIRST = "0b9e8d7c-6a5f-4e3d-8c2b-1a0f9e8d7c6b";
const SECOND = "5c1d2e3f-4a5b-4c6d-8e7f-9a0b1c2d3e4f";
const DASHBOARD = "7d0c2c1e-3b8a-4f6e-9a51-2c4d6e8f0a1b";
const props = { published: true, drafts: [] };
const shown = () => screen.getByRole("status").textContent;
const address = () => window.location.pathname + window.location.search;

beforeEach(() => {
  for (const name of ["pushState", "replaceState"] as const) {
    const original = window.history[name].bind(window.history);
    vi.spyOn(window.history, name).mockImplementation((...args) => {
      original(...args);
      window.dispatchEvent(new Event("test:address"));
    });
  }
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const back = () =>
  act(async () => {
    const popped = new Promise((resolve) =>
      window.addEventListener("popstate", resolve, { once: true }),
    );
    window.history.back();
    await popped;
  });

it("reopens a chat's dashboard and trace when Back returns to it", async () => {
  window.history.replaceState(null, "", `/chat?thread=${FIRST}`);
  render(<PublishedChat {...props} threadId={FIRST} />);
  act(() => panes.setDashboard(DASHBOARD));
  act(() => panes.setTrace("toolu_1"));
  const withPanes = `/chat?thread=${FIRST}&dashboard=${DASHBOARD}&trace=toolu_1`;
  expect(address()).toBe(withPanes);

  act(() => sidebar.onSelect(SECOND));
  expect(shown()).toBe(`${SECOND} null null`);
  expect(address()).toBe(`/chat?thread=${SECOND}`);

  await back();
  expect(shown()).toBe(`${FIRST} ${DASHBOARD} toolu_1`);
  expect(address()).toBe(withPanes);
});

it("opens with nothing beside a chat Back finds without panes", async () => {
  window.history.replaceState(null, "", `/chat?thread=${FIRST}`);
  render(<PublishedChat {...props} threadId={FIRST} />);
  act(() => sidebar.onSelect(SECOND));
  act(() => panes.setDashboard(DASHBOARD));
  await back();
  expect(shown()).toBe(`${FIRST} null null`);
  expect(address()).toBe(`/chat?thread=${FIRST}`);
});

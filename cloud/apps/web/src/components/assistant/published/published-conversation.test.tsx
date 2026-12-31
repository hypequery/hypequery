// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import type { Answer } from "@hypequery/embed/internal/protocol";
import type { DashboardChange } from "@/lib/dashboards/assistant";
import { PublishedConversation } from "./published-conversation";

const chat = vi.hoisted(() => ({
  push: vi.fn(),
  onDashboard: null as ((change: DashboardChange) => void) | null,
  entries: [] as unknown[],
  onUndone: null as ((dashboardId: string) => void) | null,
  onSend: undefined as ((text: string) => void) | undefined,
  disabled: undefined as boolean | undefined,
  starters: undefined as readonly unknown[] | undefined,
  setInput: vi.fn(),
  send: vi.fn(async () => true),
}));
/** A step flagged in the trace pane, if any. */
const flagged = vi.hoisted(() => ({ step: null as { answerId: string } | null }));
vi.mock("@/components/assistant/trace/use-flagged-step", () => ({
  useFlaggedStep: () => ({
    ...flagged,
    reason: null,
    message: (text: string) => [text, { flag: flagged.step }] as const,
  }),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: chat.push }) }));
vi.mock("@/components/assistant/use-assistant-chat", () => ({
  useAssistantChat: (input: { onDashboard: (change: DashboardChange) => void }) => {
    chat.onDashboard = input.onDashboard;
    return {
      threadId: null,
      activity: null,
      entries: chat.entries,
      setInput: chat.setInput,
      send: chat.send,
    };
  },
}));
// The chat draws the card's actions; here, for one answer, and each entry's extras.
vi.mock("@/components/assistant/assistant-chat", () => ({
  AssistantChat: (props: {
    config: {
      answerActions?: (answer: Answer, replace: () => void) => ReactNode;
      extras?: (entry: unknown, index: number) => ReactNode;
      onSend?: (text: string) => void;
      disabled?: boolean;
      starters?: readonly unknown[];
      aboveComposer?: ReactNode;
    };
  }) => {
    chat.onSend = props.config.onSend;
    chat.disabled = props.config.disabled;
    chat.starters = props.config.starters;
    return (
      <div>
        {props.config.aboveComposer}
        {props.config.answerActions?.(answer, () => undefined)}
        {chat.entries.map((entry, index) => (
          <div key={index}>{props.config.extras?.(entry, index)}</div>
        ))}
      </div>
    );
  },
}));
vi.mock("@/components/dashboards/chat/dashboard-change-card", () => ({
  DashboardChangeCard: (props: { onUndone?: (dashboardId: string) => void }) => {
    chat.onUndone = props.onUndone ?? null;
    return null;
  },
}));
vi.mock("@/components/dashboards/pin/edit-answer", () => ({ EditAnswer: () => null }));
vi.mock("@/components/dashboards/pin/add-to-dashboard", () => ({
  AddToDashboard: (props: { onOpen?: unknown }) => (
    <span data-testid="pin">{props.onOpen ? "opens beside the chat" : "links to it"}</span>
  ),
}));

const answer = {
  answerId: "toolu_1",
  title: "Revenue",
  dataset: "orders",
  query: { measures: ["revenue"] },
  chart: { type: "kpi", y: ["revenue"] },
} as Answer;

const props = {
  published: true,
  drafts: [],
  onThread: () => undefined,
  onHandoff: () => undefined,
};

afterEach(() => {
  cleanup();
  chat.entries = [];
  flagged.step = null;
  vi.clearAllMocks();
});

const change = (dashboardId: string, revision: number): DashboardChange => ({
  action: "updated",
  dashboardId,
  title: "Revenue overview",
  fromRevision: revision - 1,
  revision,
  summary: [],
});

it("opens a pinned answer's dashboard beside Production chat", () => {
  render(<PublishedConversation {...props} />);
  expect(screen.getByTestId("pin").textContent).toBe("opens beside the chat");
});

it("never leaves a dashboard's own page to open another one it pinned to", () => {
  render(
    <PublishedConversation {...props} hostDashboard={{ id: "d1", onChange: () => undefined }} />,
  );
  expect(screen.getByTestId("pin").textContent).toBe("links to it");
});

it("beside a dashboard's page, shows its own changes and never leaves for another mid-turn", () => {
  const onChange = vi.fn();
  render(<PublishedConversation {...props} hostDashboard={{ id: "d1", onChange }} />);
  act(() => chat.onDashboard!(change("d2", 3)));
  expect(chat.push).not.toHaveBeenCalled();
  expect(onChange).not.toHaveBeenCalled();
  act(() => chat.onDashboard!(change("d1", 5)));
  expect(onChange).toHaveBeenCalledWith(5);
});

it("reloads the dashboard whose changes were undone, not another", () => {
  chat.entries = [{ dashboards: [change("d2", 3), change("d1", 5)] }];
  const onChange = vi.fn();
  render(<PublishedConversation {...props} hostDashboard={{ id: "d1", onChange }} />);
  act(() => chat.onUndone!("d2"));
  expect(onChange).not.toHaveBeenCalled();
  expect(chat.push).not.toHaveBeenCalled();
  act(() => chat.onUndone!("d1"));
  expect(onChange).toHaveBeenCalledWith(null);
});

it("clears the composer when a flagged step's message goes", () => {
  flagged.step = { answerId: "toolu_1" };
  render(<PublishedConversation {...props} />);
  act(() => chat.onSend!("This total is wrong"));
  expect(chat.setInput).toHaveBeenCalledWith("");
  expect(chat.send).toHaveBeenCalledWith("This total is wrong", {
    flag: { answerId: "toolu_1" },
  });
});

const KEY = "Set ANTHROPIC_API_KEY for the web service.";
const conversation = (over: Partial<Parameters<typeof PublishedConversation>[0]>) => (
  <PublishedConversation published drafts={[]} onThread={() => {}} onHandoff={() => {}} {...over} />
);

it("says the instance has no AI key before a question is asked, and holds the composer", () => {
  render(conversation({ assistantUnavailable: KEY }));
  expect(screen.getByRole("note", { name: "Assistant unavailable" }).textContent).toContain(KEY);
  expect(
    screen.getByRole("link", { name: "edit the data model by hand" }).getAttribute("href"),
  ).toBe("/datasets");
  expect(chat.disabled).toBe(true);
  expect(chat.starters).toEqual([]);
});

it("tells members who don't see the model who to ask instead", () => {
  render(conversation({ assistantUnavailable: KEY, modelHidden: true }));
  const note = screen.getByRole("note", { name: "Assistant unavailable" });
  expect(note.textContent).toContain("Ask an admin");
  expect(note.textContent).not.toContain("ANTHROPIC_API_KEY");
  expect(screen.queryByRole("link")).toBeNull();
});

it("says nothing when the assistant can answer", () => {
  render(conversation({}));
  expect(screen.queryByRole("note", { name: "Assistant unavailable" })).toBeNull();
  expect(chat.disabled).toBe(false);
  expect(chat.starters?.length).toBeGreaterThan(0);
});

it("doesn't offer chat after the first publish when the assistant can't answer", () => {
  const welcome = { host: null, datasets: [] };
  const view = render(conversation({ welcome, assistantUnavailable: KEY }));
  expect(screen.getByRole("dialog", { name: "You're live" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: /Chat to your data/ })).toBeNull();
  view.unmount();
  render(conversation({ welcome }));
  expect(screen.getByRole("button", { name: /Chat to your data/ })).toBeTruthy();
});

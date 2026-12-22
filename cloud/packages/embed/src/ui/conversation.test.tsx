// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { ConversationEntries } from "./conversation";
import type { ChatTurn, PendingTurn, TurnAnswer } from "./types";

afterEach(cleanup);

const answer = (answerId: string, afterReply?: number): TurnAnswer => ({
  answerId,
  title: answerId,
  dataset: "orders",
  query: { measures: ["revenue"] },
  chart: { type: "kpi" },
  ...(afterReply === undefined ? {} : { afterReply }),
});

function order(turn: ChatTurn) {
  const { container } = render(
    <ConversationEntries
      chat={{ entries: [turn], streaming: null, activity: null, running: false }}
      renderAnswer={(card) => <p data-answer>{card.answerId}</p>}
    />,
  );
  return [...container.querySelectorAll("[data-answer], [data-slot='markdown']")].map(
    (node) => node.textContent,
  );
}

describe("answer cards in a turn", () => {
  it("sit before the reply that followed them, and unplaced ones after the last reply", () => {
    const turn: ChatTurn = {
      kind: "turn",
      user: "Revenue?",
      replies: ["Looking.", "Highest in May."],
      steps: [],
      // An older stored turn has no place for its card.
      answers: [answer("placed", 1), answer("unplaced")],
      at: "2026-10-20T00:00:00.000Z",
    };
    expect(order(turn)).toEqual(["Looking.", "placed", "Highest in May.", "unplaced"]);
  });
});

describe("a turn's steps", () => {
  const turn: ChatTurn = {
    kind: "turn",
    user: "Add revenue",
    replies: ["Done."],
    steps: [
      { label: "Read orders", ok: true },
      { label: "Checked amount", ok: true },
      { label: "Added measure revenue", ok: true },
    ],
    at: "2026-10-20T00:00:00.000Z",
  };
  const draw = (entry: ChatTurn | PendingTurn, streaming: string | null, activity: string | null) =>
    render(<ConversationEntries chat={{ entries: [entry], streaming, activity, running: true }} />);

  it("show only what the assistant is doing now while it works", () => {
    const live: PendingTurn = { ...turn, replies: [], pending: true };
    const view = draw(live, null, "Checking revenue");
    expect(screen.getByRole("status").textContent).toBe("Checking revenue…");
    expect(screen.queryByText("Read orders")).toBeNull();
    view.rerender(
      <ConversationEntries
        chat={{ entries: [live], streaming: null, activity: null, running: true }}
      />,
    );
    expect(screen.getByText("Added measure revenue")).toBeTruthy();
    expect(screen.queryByText("Checked amount")).toBeNull();
  });

  it("collapse to 'Show all N steps' once the turn is done", () => {
    const { container } = draw(turn, null, null);
    expect(screen.getByText("Show all 3 steps")).toBeTruthy();
    expect(screen.queryByText("Read orders")).toBeNull();
    const details = container.querySelector("[data-slot='turn-step-trail']") as HTMLDetailsElement;
    details.open = true;
    fireEvent(details, new Event("toggle"));
    expect(screen.getByText("Read orders")).toBeTruthy();
  });

  it("say why a query failed: its category, code and request ID", () => {
    const failed: PendingTurn = {
      ...turn,
      replies: [],
      steps: [
        {
          label: "A query did not run; the reason went back to the assistant",
          ok: false,
          failure: {
            category: "input-invalid",
            code: "HQ_FIELD_UNKNOWN",
            requestId: "3f1d9c2e-5b4a-4c8d-9e7f-1a2b3c4d5e6f",
          },
        },
      ],
      pending: true,
    };
    const { container } = draw(failed, null, null);
    const details = container.querySelector("[data-slot='step-failure']");
    expect(details?.textContent).toContain("Invalid query · HQ_FIELD_UNKNOWN");
    expect(details?.querySelector("[data-slot='request-id']")?.textContent).toBe(
      "Request ID: 3f1d9c2e-5b4a-4c8d-9e7f-1a2b3c4d5e6f",
    );
  });

  it("stream a reply without a caret after it", () => {
    const live: PendingTurn = { ...turn, replies: [], steps: [], pending: true };
    const { container } = draw(live, "Adding rev", null);
    expect(screen.getByText("Adding rev")).toBeTruthy();
    expect(container.querySelector(".hq-caret")).toBeNull();
  });
});

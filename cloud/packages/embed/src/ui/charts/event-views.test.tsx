// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { Answer, Row } from "../../protocol";
import { funnelResult, retentionCurve, retentionResult, steepestDrop } from "../../charts";
import { AnswerSourceProvider, type AnswerSource } from "../answer-source";
import { ConversationEntries } from "../conversation";
import { EventAnswerCard } from "../event-answer-card";
import type { EventOperation } from "../dashboard/lib/event-tile";
import { EventFunnelView } from "./event-funnel";
import { RetentionView } from "./retention-heatmap";
import { describeEventOperation } from "./event-analysis";

/** AN-V3: funnel and retention results, as chat cards and tiles draw them. */

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const step = (
  name: string,
  index: number,
  entities: number,
  previous: number | null,
  first: number | null,
  dropoff: number,
  extra: Row = {},
): Row => ({
  ...extra,
  step: name,
  step_index: index,
  entities,
  conversion_from_previous: previous,
  conversion_from_first: first,
  dropoff,
});

const funnelRows = [
  step("signed_up", 1, 1000, 1, 1, 0),
  step("first_query", 2, 600, 0.6, 0.6, 400),
  step("subscribed", 3, 120, 0.2, 0.12, 480),
];

const ref = (name: string) => ({ kind: "reference", name });
const eq = (name: string, value: string) => ({
  kind: "comparison",
  operator: "eq",
  left: ref(name),
  right: { kind: "literal", value },
});
const funnel: EventOperation = {
  kind: "funnel",
  steps: [
    { name: "signed_up", where: [eq("eventName", "signup")] },
    { name: "first_query", where: [eq("eventName", "query_run")] },
    { name: "subscribed", where: [eq("eventName", "subscribe")] },
  ],
  window: "14 day",
  filters: [
    {
      kind: "comparison",
      operator: "inDateRange",
      left: ref("occurredAt"),
      right: { kind: "literal", value: "last 90 days" },
    },
  ],
};

describe("funnel results", () => {
  it("shape rows into steps, and find the steepest drop", () => {
    const result = funnelResult(funnelRows);
    expect(result.steps).toEqual(["signed_up", "first_query", "subscribed"]);
    expect(result.groups).toHaveLength(1);
    expect(steepestDrop(result.groups[0]!.steps)?.name).toBe("subscribed");
  });

  it("group a breakdown by its values in the rows' rank order", () => {
    const rows = [
      step("a", 1, 10, 1, 1, 0, { plan: "pro" }),
      step("b", 2, 5, 0.5, 0.5, 5, { plan: "pro" }),
      step("a", 1, 8, 1, 1, 0, { plan: null }),
      step("b", 2, 2, 0.25, 0.25, 6, { plan: null }),
    ];
    const result = funnelResult(rows, ["plan"]);
    expect(result.breakdown).toEqual(["plan"]);
    expect(result.groups.map((group) => group.label)).toEqual(["pro", "(none)"]);
  });
});

describe("the funnel view", () => {
  it("shows each step's count, conversion and drop-off, the steepest highlighted", () => {
    const { container } = render(<EventFunnelView rows={funnelRows} title="Signup funnel" />);
    const figure = screen.getByRole("figure", { name: "Signup funnel" });
    expect(within(figure).getByText("Signed up")).toBeTruthy();
    expect(within(figure).getByText("1,000")).toBeTruthy();
    const drops = container.querySelectorAll("[data-slot=funnel-dropoff]");
    expect(drops).toHaveLength(2);
    expect(drops[0]!.textContent).toContain("60% continued");
    expect(drops[0]!.textContent).toContain("400 dropped off");
    // The 20% step is the steepest: highlighted, and said in words.
    expect(drops[1]!.getAttribute("data-steepest")).toBe("true");
    expect(drops[1]!.textContent).toContain("biggest drop");
    expect(figure.textContent).not.toContain("reached");
  });

  it("draws a breakdown as grouped bars with each group's overall conversion", () => {
    const rows = [
      step("a", 1, 10, 1, 1, 0, { plan: "pro" }),
      step("b", 2, 5, 0.5, 0.5, 5, { plan: "pro" }),
      step("a", 1, 8, 1, 1, 0, { plan: "free" }),
      step("b", 2, 2, 0.25, 0.25, 6, { plan: "free" }),
    ];
    render(<EventFunnelView rows={rows} title="By plan" breakdown={["plan"]} />);
    expect(screen.getByText("pro · 50% overall")).toBeTruthy();
    expect(screen.getByText("free · 25% overall")).toBeTruthy();
  });

  it("draws a trend as a line of overall conversion by cohort", () => {
    const rows = [
      step("a", 1, 10, 1, 1, 0, { cohort: "2026-10-05" }),
      step("b", 2, 4, 0.4, 0.4, 6, { cohort: "2026-10-05" }),
      step("a", 1, 10, 1, 1, 0, { cohort: "2026-10-12" }),
      step("b", 2, 6, 0.6, 0.6, 4, { cohort: "2026-10-12" }),
    ];
    const { container } = render(<EventFunnelView rows={rows} title="Trend" grain="week" />);
    expect(container.querySelector("[data-chart=event-funnel-trend]")).toBeTruthy();
    expect(container.querySelectorAll("circle")).toHaveLength(2);
    expect(container.querySelector("circle title")?.textContent).toContain("40% reached B");
  });
});

const retentionRows: Row[] = [
  { cohort: "2026-10-05", period: 1, entities: 40, retained: 18, rate: 0.45 },
  { cohort: "2026-10-05", period: 2, entities: 40, retained: 12, rate: 0.3 },
  { cohort: "2026-10-12", period: 1, entities: 60, retained: 30, rate: 0.5 },
];

describe("retention", () => {
  it("shapes cohorts by period and a weighted curve", () => {
    const result = retentionResult(retentionRows);
    expect(result.periods).toEqual([1, 2]);
    const curve = retentionCurve(result.groups[0]!, result.periods);
    // Period 1 covers both cohorts: 48 of 100.
    expect(curve[0]).toMatchObject({ entities: 100, retained: 48, rate: 0.48 });
    expect(curve[1]).toMatchObject({ entities: 40, retained: 12, rate: 0.3 });
  });

  it("draws a cohort heatmap in percent, with counts on hover and uncovered periods blank", () => {
    render(<RetentionView rows={retentionRows} title="Retention" grain="week" />);
    const cell = screen.getByText("45%");
    expect(cell.getAttribute("title")).toContain("18 of 40 came back");
    expect(screen.getAllByRole("columnheader").map((header) => header.textContent)).toEqual([
      "Cohort",
      "Size",
      "Week 1",
      "Week 2",
    ]);
    // The later cohort has no full second week yet.
    expect(screen.getAllByLabelText("Not yet observed")).toHaveLength(1);
    expect(screen.getByText("48%")).toBeTruthy();
  });
});

describe("event answer cards", () => {
  const answer: Answer = {
    answerId: "toolu_9",
    title: "Signup funnel",
    dataset: "activity",
    query: {},
    chart: { type: "funnel", x: "step", y: ["entities"] },
    event: { operation: funnel },
  };

  it("run their operation through the source and draw the funnel", async () => {
    const runEventOperation = vi.fn(async () => ({ rows: funnelRows, requestId: "req-1" }));
    const runQuery = vi.fn(async () => []);
    render(
      <AnswerSourceProvider source={{ runQuery, runEventOperation }}>
        <EventAnswerCard answer={answer as never} />
      </AnswerSourceProvider>,
    );
    expect(await screen.findByText("1,000")).toBeTruthy();
    expect(runEventOperation).toHaveBeenCalledWith("activity", funnel, expect.any(AbortSignal));
    expect(runQuery).not.toHaveBeenCalled();
    // The table holds the same rows.
    fireEvent.click(screen.getByRole("button", { name: "Table" }));
    expect(screen.getByRole("table")).toBeTruthy();
    // How it's calculated, in words.
    expect(
      screen.getByText(/Funnel: signed_up → first_query → subscribed, within 14 day/),
    ).toBeTruthy();
  });

  it("say when the host can't run them", async () => {
    render(
      <AnswerSourceProvider source={{ runQuery: vi.fn(async () => []) }}>
        <EventAnswerCard answer={answer as never} />
      </AnswerSourceProvider>,
    );
    expect(await screen.findByText("Funnels and retention can't run here.")).toBeTruthy();
  });

  it("replace the query card in a conversation", async () => {
    const runEventOperation = vi.fn(async () => funnelRows);
    const source: AnswerSource = { runQuery: vi.fn(async () => []), runEventOperation };
    render(
      <AnswerSourceProvider source={source}>
        <ConversationEntries
          chat={
            {
              entries: [
                {
                  kind: "turn",
                  user: "Where do signups drop off?",
                  replies: [],
                  steps: [],
                  at: "2026-11-22T10:00:00.000Z",
                  answers: [{ ...answer, afterReply: 0 }],
                },
              ],
              running: false,
            } as never
          }
        />
      </AnswerSourceProvider>,
    );
    expect(await screen.findByText("1,000")).toBeTruthy();
    expect(document.querySelector("[data-answer-kind=funnel]")).toBeTruthy();
  });

  it("describe retention in words", () => {
    expect(
      describeEventOperation({
        kind: "retention",
        start: { where: [eq("eventName", "signup")] },
        return: { where: [eq("eventName", "query_run")] },
        grain: "week",
        periods: 8,
        filters: funnel.filters,
        breakdown: ["plan"],
      }),
    ).toEqual([
      "Retention by week cohort over 8 weeks.",
      "Starts a cohort: eventName = signup.",
      "Counts as coming back: eventName = query_run.",
      "Events where occurredAt inDateRange last 90 days.",
      "Split by plan (largest 25).",
    ]);
  });
});

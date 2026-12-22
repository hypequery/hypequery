import { describe, expect, it, vi } from "vitest";
import {
  breakdownOptions,
  emptyEventDraft,
  eventDraftOf,
  eventDraftProblem,
  eventTileOf,
  stepNameOf,
  suggestedEventTitle,
  withStepValues,
  type EventTileDraft,
} from "@hypequery/embed/internal/dashboard-lib/event-tile-draft";
import { withEventTile, type EventTile } from "@hypequery/embed/internal/dashboard-lib/event-tile";
import { runEventAnalysisTool } from "@/lib/analyses/run-event-analysis";
import { dashboardFieldCatalog } from "@/lib/dashboards/field-catalog";

/** The event tile editor's draft and the tile it saves. */

const dimension = (name: string, type = "string") => ({
  name,
  type,
  source: { kind: "column", column: name },
  filterable: true,
  groupable: true,
});

// The contract chat's own tests use (run-event-analysis.test.ts).
const contract = {
  kind: "hypequery-deployment",
  version: 2,
  datasets: [
    {
      name: "activity",
      source: "analytics.activity",
      timeField: "occurredAt",
      events: { entity: "userId", event: "eventName" },
      dimensions: [
        dimension("userId"),
        dimension("eventName"),
        dimension("plan"),
        dimension("occurredAt", "timestamp"),
      ],
      measures: [],
      filters: [
        { name: "eventName", field: "eventName", operators: ["eq", "in"] },
        { name: "plan", field: "plan", operators: ["eq"] },
        { name: "occurredAt", field: "occurredAt", operators: ["gte", "lt", "inDateRange"] },
      ],
      relationships: [],
      tenant: { kind: "not-required" },
      endpoint: { path: "/activity", access: { kind: "public" }, tenant: { kind: "not-required" } },
    },
  ],
} as never;

// What the editor is given: the dashboard field catalog of that contract.
const [activity] = dashboardFieldCatalog(contract, new Set(["activity"]), true);
const model = activity!.events!;

const ref = (name: string) => ({ kind: "reference", name });
const eq = (name: string, value: unknown) => ({
  kind: "comparison",
  operator: "eq",
  left: ref(name),
  right: { kind: "literal", value },
});
const range = (value = "last 90 days") => ({
  kind: "comparison",
  operator: "inDateRange",
  left: ref("occurredAt"),
  right: { kind: "literal", value },
});

/** A draft with each step's values picked, as a member clicks them. */
function picked(draft: EventTileDraft, ...values: string[][]): EventTileDraft {
  let next: EventTileDraft = {
    ...draft,
    steps: values.map((_, index) => draft.steps[index] ?? { ...draft.steps[0]!, name: "" }),
  };
  values.forEach((value, index) => {
    next = withStepValues(next, index, value);
  });
  return next;
}

const built = (draft: EventTileDraft, saved?: Pick<EventTile, "layout">) => {
  const result = eventTileOf(draft, model, saved);
  if ("problem" in result) throw new Error(result.problem);
  return result.tile;
};

describe("the event tile draft", () => {
  it("reads the event model chat is told about", () => {
    expect(model).toEqual({
      entity: "userId",
      event: "eventName",
      time: "occurredAt",
      properties: ["eventName", "plan"],
    });
  });

  it("starts a funnel with two empty steps over the last 90 days, and says what's missing", () => {
    const draft = emptyEventDraft("funnel", "activity", model);
    expect(draft.steps).toHaveLength(2);
    expect(draft.steps[0]).toMatchObject({ field: "eventName", values: [] });
    expect(eventDraftProblem(draft)).toBe("Pick an event for step 1.");
    expect(eventTileOf(draft, model)).toEqual({ problem: "Pick an event for step 1." });
    const retention = emptyEventDraft("retention", "activity", model);
    expect(eventDraftProblem(retention)).toBe("Pick the starting event.");
    expect(eventDraftProblem(picked(retention, ["signup"], []))).toBe("Pick the returning event.");
  });

  it("builds a funnel of eq steps, a window and one date range", () => {
    const draft = picked(emptyEventDraft("funnel", "activity", model), ["signup"], ["query_run"]);
    expect(built(draft)).toEqual({
      title: "Funnel: signup → query_run",
      dataset: "activity",
      operation: {
        kind: "funnel",
        steps: [
          { name: "signup", where: [eq("eventName", "signup")] },
          { name: "query_run", where: [eq("eventName", "query_run")] },
        ],
        window: "7 day",
        filters: [range()],
      },
    });
  });

  it("makes several values of one step an in comparison, and reads it back", () => {
    const draft = picked(
      emptyEventDraft("funnel", "activity", model),
      ["signup", "invited"],
      ["query_run"],
    );
    const tile = built(draft);
    const first = tile.operation.kind === "funnel" ? tile.operation.steps[0] : null;
    expect(first).toEqual({
      name: "signup",
      where: [
        {
          kind: "comparison",
          operator: "in",
          left: ref("eventName"),
          right: {
            kind: "literal",
            value: { $hypequery: { type: "array", version: 1, values: ["signup", "invited"] } },
          },
        },
      ],
    });
    const back = eventDraftOf({ id: "t", ...tile }, model);
    expect(back.steps[0]!.values).toEqual(["signup", "invited"]);
    expect(built(back)).toEqual(tile);
  });

  it("builds retention from a starting and a returning event, by grain and periods", () => {
    const draft: EventTileDraft = {
      ...picked(emptyEventDraft("retention", "activity", model), ["signup"], ["query_run"]),
      grain: "month",
      periods: 6,
      breakdown: ["plan"],
      breakdownLimit: 10,
      range: "last 365 days",
    };
    expect(built(draft)).toEqual({
      title: "Retention: signup → query_run",
      dataset: "activity",
      operation: {
        kind: "retention",
        start: { where: [eq("eventName", "signup")] },
        return: { where: [eq("eventName", "query_run")] },
        grain: "month",
        periods: 6,
        filters: [range("last 365 days")],
        breakdown: ["plan"],
        breakdownLimit: 10,
      },
    });
  });

  it("leaves out a breakdown limit without a breakdown, and the order and trend unless set", () => {
    const draft: EventTileDraft = {
      ...picked(emptyEventDraft("funnel", "activity", model), ["a"], ["b"]),
      breakdownLimit: 10,
    };
    const operation = built(draft).operation;
    expect(operation).not.toHaveProperty("breakdownLimit");
    expect(operation).not.toHaveProperty("order");
    expect(operation).not.toHaveProperty("by");
    const any = built({ ...draft, order: "any", by: "week", window: { amount: 2, unit: "hour" } });
    expect(any.operation).toMatchObject({ order: "any", by: "week", window: "2 hour" });
  });

  it("names steps from their values: identifiers, unique, never starting with a digit", () => {
    expect(stepNameOf(["Signed up"], new Set())).toBe("signed_up");
    expect(stepNameOf(["signup"], new Set(["signup"]))).toBe("signup_2");
    expect(stepNameOf(["404 page"], new Set())).toBe("step_404_page");
    expect(stepNameOf(["!!!"], new Set())).toBe("step");
    const twice = picked(
      emptyEventDraft("funnel", "activity", model),
      ["page_view"],
      ["page_view"],
    );
    expect(twice.steps.map((step) => step.name)).toEqual(["page_view", "page_view_2"]);
    // A saved step's own name stays when its values change.
    const named: EventTileDraft = {
      ...twice,
      steps: [{ ...twice.steps[0]!, name: "landed" }, twice.steps[1]!],
    };
    expect(withStepValues(named, 0, ["home_view"]).steps[0]!.name).toBe("landed");
  });

  it("refuses a window over 365 days, periods over 52 and a breakdown limit over 100", () => {
    const funnel = picked(emptyEventDraft("funnel", "activity", model), ["a"], ["b"]);
    expect(eventDraftProblem({ ...funnel, window: { amount: 53, unit: "week" } })).toBe(
      "The window can be at most 365 days.",
    );
    expect(eventDraftProblem({ ...funnel, window: { amount: Number.NaN, unit: "day" } })).toBe(
      "The window is a whole number of at least 1.",
    );
    expect(eventDraftProblem({ ...funnel, breakdown: ["plan"], breakdownLimit: 101 })).toBe(
      "Show the largest 1 to 100 groups.",
    );
    const retention = picked(emptyEventDraft("retention", "activity", model), ["a"], ["b"]);
    expect(eventDraftProblem({ ...retention, periods: 53 })).toBe(
      "Periods is a whole number from 1 to 52.",
    );
  });

  it("offers breakdowns the result doesn't already name", () => {
    const withReserved = { ...model, properties: [...model.properties, "step", "cohort"] };
    expect(breakdownOptions("funnel", withReserved)).toEqual(["eventName", "plan"]);
    expect(breakdownOptions("retention", { ...model, properties: ["rate", "plan"] })).toEqual([
      "plan",
    ]);
  });

  it("reads a saved tile back without losing what the editor doesn't show", () => {
    const tile: EventTile = {
      id: "event-1",
      title: "Activation",
      dataset: "activity",
      layout: { w: 4, h: 2 },
      operation: {
        kind: "funnel",
        steps: [
          { name: "signed_up", where: [eq("eventName", "signup"), eq("plan", "pro")] },
          {
            name: "converted",
            where: [{ kind: "comparison", operator: "isNotNull", left: ref("plan") }],
          },
        ],
        window: "90 second",
        order: "strict",
        filters: [
          {
            kind: "comparison",
            operator: "gte",
            left: ref("occurredAt"),
            right: { kind: "literal", value: "2026-01-01" },
          },
          {
            kind: "comparison",
            operator: "lt",
            left: ref("occurredAt"),
            right: { kind: "literal", value: "2026-04-01" },
          },
          eq("plan", "pro"),
        ],
        entity: "userId",
        timezone: "Europe/London",
      },
    };
    const draft = eventDraftOf(tile, model);
    expect(draft.steps[0]).toEqual({
      name: "signed_up",
      field: "eventName",
      values: ["signup"],
      kept: [eq("plan", "pro")],
    });
    expect(draft.steps[1]!.values).toEqual([]);
    expect(draft.steps[1]!.kept).toHaveLength(1);
    expect(draft.range).toBeNull();
    expect(draft.keptRange).toHaveLength(2);
    expect(draft.keptFilters).toEqual([eq("plan", "pro")]);
    expect(draft.window).toEqual({ amount: 90, unit: "second" });
    const { id, ...content } = tile;
    void id;
    expect(built(draft, tile)).toEqual(content);
    // Picking a preset range replaces the saved one.
    expect(built({ ...draft, range: "last 30 days" }, tile).operation.filters).toEqual([
      range("last 30 days"),
      eq("plan", "pro"),
    ]);
  });

  it("suggests a title from the steps", () => {
    const draft = picked(emptyEventDraft("funnel", "activity", model), ["signup"], []);
    expect(suggestedEventTitle(draft)).toBe("Funnel: signup → …");
  });
});

describe("the event tile editor and chat", () => {
  it("saves the tile chat's run_event_analysis pins for the same request", async () => {
    // Chat: "Funnel from signup to first query within 7 days over the last 90 days, by plan."
    const operation = {
      kind: "funnel",
      steps: [
        { name: "signup", where: [eq("eventName", "signup")] },
        { name: "query_run", where: [eq("eventName", "query_run")] },
      ],
      window: "7 day",
      filters: [range()],
      breakdown: ["plan"],
    };
    const runQuery = vi.fn(async () => ({ ok: true as const, rows: [] }));
    const chat = await runEventAnalysisTool(
      "toolu_1",
      { dataset: "activity", title: "Signup to first query", operation },
      runQuery,
      contract,
      true,
    );
    expect(chat.isError).toBe(false);
    const answer = chat.answer!;
    // "Add to dashboard" (pin-answer.ts) pins it so.
    const pinned = withEventTile(
      { tiles: [] } as { tiles: { id: string }[]; eventTiles?: EventTile[] },
      {
        title: answer.title.slice(0, 120),
        dataset: answer.dataset,
        operation: answer.event.operation,
      },
    ).eventTiles![0]!;

    // The editor: the same picks.
    const draft: EventTileDraft = {
      ...picked(emptyEventDraft("funnel", "activity", model), ["signup"], ["query_run"]),
      title: "Signup to first query",
      breakdown: ["plan"],
    };
    const { id, ...chatTile } = pinned;
    void id;
    expect(built(draft)).toEqual(chatTile);
    // And chat's pinned tile opens in the editor and saves unchanged.
    expect(built(eventDraftOf(pinned, model))).toEqual(chatTile);
  });

  it("saves the retention tile chat pins for the same request", async () => {
    const operation = {
      kind: "retention",
      start: { where: [eq("eventName", "signup")] },
      return: { where: [eq("eventName", "query_run")] },
      grain: "week",
      periods: 8,
      filters: [range()],
    };
    const chat = await runEventAnalysisTool(
      "toolu_2",
      { dataset: "activity", title: "Weekly retention", operation },
      vi.fn(async () => ({ ok: true as const, rows: [] })),
      contract,
      true,
    );
    const draft: EventTileDraft = {
      ...picked(emptyEventDraft("retention", "activity", model), ["signup"], ["query_run"]),
      title: "Weekly retention",
    };
    expect(built(draft)).toEqual({
      title: chat.answer!.title,
      dataset: chat.answer!.dataset,
      operation: chat.answer!.event.operation,
    });
  });
});

import { describe, expect, it, vi } from "vitest";
import {
  EVENT_ANALYSIS_TOOL,
  EVENT_ANALYSIS_RULE,
  eventDatasets,
  isEventOperationBody,
  runEventAnalysisTool,
} from "./run-event-analysis";
import type { QueryOutcome } from "./run-query";

/** AN-V3: `run_event_analysis`, the chat's funnel and retention tool. */

const dimension = (name: string, type = "string") => ({
  name,
  type,
  source: { kind: "column", column: name },
  filterable: true,
  groupable: true,
});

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
        dimension("internal_note"),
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
    {
      name: "orders",
      source: "analytics.orders",
      dimensions: [dimension("status")],
      measures: [],
      filters: [],
      relationships: [],
      tenant: { kind: "not-required" },
      endpoint: { path: "/orders", access: { kind: "public" }, tenant: { kind: "not-required" } },
    },
  ],
} as never;

const ref = (name: string) => ({ kind: "reference", name });
const eq = (name: string, value: string) => ({
  kind: "comparison",
  operator: "eq",
  left: ref(name),
  right: { kind: "literal", value },
});
const funnel = {
  kind: "funnel",
  steps: [
    { name: "signed_up", where: [eq("eventName", "signup")] },
    { name: "first_query", where: [eq("eventName", "query_run")] },
  ],
  window: "7 day",
  filters: [
    {
      kind: "comparison",
      operator: "inDateRange",
      left: ref("occurredAt"),
      right: { kind: "literal", value: "last 90 days" },
    },
  ],
};
const input = (overrides: Record<string, unknown> = {}) => ({
  dataset: "activity",
  title: "Signup to first query",
  operation: funnel,
  ...overrides,
});

const rows = [
  {
    step: "signed_up",
    step_index: 1,
    entities: 10,
    conversion_from_previous: 1,
    conversion_from_first: 1,
    dropoff: 0,
  },
  {
    step: "first_query",
    step_index: 2,
    entities: 4,
    conversion_from_previous: 0.4,
    conversion_from_first: 0.4,
    dropoff: 6,
  },
];
const ok = (data: readonly Record<string, unknown>[] = rows): QueryOutcome => ({
  ok: true,
  rows: data,
  requestId: "req-1",
});

describe("run_event_analysis", () => {
  it("runs the operation through runQuery and keeps it on the answer card", async () => {
    const runQuery = vi.fn(async () => ok());
    const result = await runEventAnalysisTool("toolu_1", input(), runQuery, contract, true);
    expect(runQuery).toHaveBeenCalledWith("activity", funnel);
    expect(result.isError).toBe(false);
    expect(result.answer).toMatchObject({
      answerId: "toolu_1",
      title: "Signup to first query",
      dataset: "activity",
      query: {},
      chart: { type: "funnel", x: "step", y: ["entities"] },
      event: { operation: funnel },
      rowCount: 2,
      requestId: "req-1",
    });
    expect(JSON.parse(result.content)).toEqual({ rowCount: 2, rows });
  });

  it("falls a retention card back to a cohort heatmap", async () => {
    const retention = {
      kind: "retention",
      start: { where: [eq("eventName", "signup")] },
      return: { where: [eq("eventName", "query_run")] },
      grain: "week",
      periods: 4,
      filters: funnel.filters,
    };
    const result = await runEventAnalysisTool(
      "toolu_2",
      input({ operation: retention }),
      vi.fn(async () => ok([])),
      contract,
      true,
    );
    expect(result.answer?.chart).toMatchObject({ type: "heatmap", x: "period", series: "cohort" });
  });

  it("refuses a dataset that declares no events, naming the ones that do", async () => {
    const runQuery = vi.fn();
    const result = await runEventAnalysisTool(
      "t",
      input({ dataset: "orders" }),
      runQuery,
      contract,
      true,
    );
    expect(result.isError).toBe(true);
    expect(result.content).toContain('"orders" isn\'t an event dataset. Event datasets: activity.');
    expect(runQuery).not.toHaveBeenCalled();
  });

  it("says so when no dataset declares events", async () => {
    const plain = {
      ...(contract as object),
      datasets: [(contract as { datasets: unknown[] }).datasets[1]],
    };
    const result = await runEventAnalysisTool("t", input(), vi.fn(), plain as never, true);
    expect(result.content).toContain("No dataset here declares events");
  });

  it.each([
    [{ operation: { ...funnel, window: "7 days" } }, "operation.window"],
    [{ operation: { ...funnel, limit: 5 } }, "operation"],
    [{ title: "" }, "title"],
    [{ extra: true }, "input"],
  ])("refuses invalid input with where it's wrong", async (overrides, where) => {
    const runQuery = vi.fn();
    const result = await runEventAnalysisTool("t", input(overrides), runQuery, contract, true);
    expect(result.isError).toBe(true);
    expect(result.content).toContain(where);
    expect(runQuery).not.toHaveBeenCalled();
  });

  it("refuses what Core's validator refuses, with the protocol path", async () => {
    const result = await runEventAnalysisTool(
      "t",
      input({
        operation: { ...funnel, breakdown: ["step"] },
      }),
      vi.fn(),
      contract,
      true,
    );
    expect(result.content).toContain("HQ_EXPRESSION_INVALID_QUERY at operation.breakdown[0]");
  });

  it("returns the gateway's refusal to the model, and no card", async () => {
    const result = await runEventAnalysisTool(
      "t",
      input(),
      vi.fn(async (): Promise<QueryOutcome> => ({
        ok: false,
        status: 400,
        message: "The time range is wider than 731 days.",
        category: "input-invalid",
        path: "$.operation.filters",
      })),
      contract,
      true,
    );
    expect(result.answer).toBeNull();
    expect(JSON.parse(result.content)).toMatchObject({
      error: "The time range is wider than 731 days.",
      path: "$.operation.filters",
    });
  });

  it("marks the query service being down", async () => {
    const result = await runEventAnalysisTool(
      "t",
      input(),
      vi.fn(async (): Promise<QueryOutcome> => ({
        ok: false,
        status: 503,
        message: "down",
        category: "executor-unavailable",
      })),
      contract,
      true,
    );
    expect(result.unavailable).toBe(true);
  });

  it("bounds what the model reads back", async () => {
    const many = Array.from({ length: 500 }, (_, index) => ({
      cohort: `2026-01-${String((index % 28) + 1).padStart(2, "0")}`,
      period: index,
      entities: 1000,
      retained: 10,
      rate: 0.01,
      plan: "x".repeat(40),
    }));
    const result = await runEventAnalysisTool(
      "t",
      input(),
      vi.fn(async () => ok(many)),
      contract,
      true,
    );
    expect(result.content.length).toBeLessThanOrEqual(8 * 1024);
    expect(JSON.parse(result.content)).toMatchObject({ rowCount: 500 });
  });

  it("tells the model which datasets are event datasets and what they hold", () => {
    expect(eventDatasets(contract, true)).toEqual([
      {
        dataset: "activity",
        entity: "userId",
        event: "eventName",
        time: "occurredAt",
        properties: ["eventName", "plan"],
      },
    ]);
    expect(EVENT_ANALYSIS_RULE).toMatch(/drop-off/);
  });

  it("keeps event datasets scoped by customer from members who can't see every customer", async () => {
    const [activity, orders] = (contract as { datasets: Record<string, unknown>[] }).datasets;
    const scoped = {
      ...(contract as object),
      datasets: [
        {
          ...activity,
          endpoint: {
            ...(activity!.endpoint as object),
            tenant: { kind: "required", dimension: "tenantId" },
          },
        },
        orders,
      ],
    } as never;
    expect(eventDatasets(scoped, true).map((entry) => entry.dataset)).toEqual(["activity"]);
    expect(eventDatasets(scoped, false)).toEqual([]);
    const runQuery = vi.fn();
    const result = await runEventAnalysisTool("t", input(), runQuery, scoped, false);
    expect(result.isError).toBe(true);
    expect(runQuery).not.toHaveBeenCalled();
  });

  it("recognises the bodies the events route runs", () => {
    expect(isEventOperationBody(funnel)).toBe(true);
    expect(isEventOperationBody({ kind: "retention" })).toBe(true);
    expect(isEventOperationBody({ measures: ["x"] })).toBe(false);
    expect(isEventOperationBody(null)).toBe(false);
  });

  it("keeps its schema small", () => {
    const bytes = new TextEncoder().encode(JSON.stringify(EVENT_ANALYSIS_TOOL)).byteLength;
    expect(bytes).toBeLessThan(3_000);
  });
});

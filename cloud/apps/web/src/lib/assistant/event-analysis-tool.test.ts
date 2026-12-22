import { describe, expect, it, vi } from "vitest";
import { chatSetup } from "./prompts";
import { runTool, toolsFor } from "./tools";
import type { ChatMode } from "./chat-types";

/** AN-V3: run_event_analysis in the app's chats. */

const dimension = (name: string, type = "string") => ({
  name,
  type,
  source: { kind: "column", column: name },
  filterable: true,
  groupable: true,
});
const activity = {
  name: "activity",
  source: "analytics.activity",
  timeField: "occurredAt",
  events: { entity: "userId", event: "eventName" },
  dimensions: [dimension("userId"), dimension("eventName"), dimension("occurredAt", "timestamp")],
  measures: [],
  filters: [
    { name: "eventName", field: "eventName", operators: ["eq"] },
    { name: "occurredAt", field: "occurredAt", operators: ["inDateRange"] },
  ],
  relationships: [],
  tenant: { kind: "not-required" },
  endpoint: { path: "/activity", access: { kind: "public" }, tenant: { kind: "not-required" } },
};
const published = (datasets: unknown[]) =>
  ({
    kind: "published",
    contract: { kind: "hypequery-deployment", version: 2, datasets },
    businessProfile: {},
  }) as unknown as ChatMode;

const names = (mode: ChatMode) => toolsFor(mode).map((spec) => spec.tool.name);
const ref = (name: string) => ({ kind: "reference", name });
const eq = (name: string, value: string) => ({
  kind: "comparison",
  operator: "eq",
  left: ref(name),
  right: { kind: "literal", value },
});
const operation = {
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
      right: { kind: "literal", value: "last 30 days" },
    },
  ],
};

describe("run_event_analysis in the chat", () => {
  it("is offered only where the queried release has an event dataset", () => {
    expect(names(published([activity]))).toContain("run_event_analysis");
    expect(names(published([{ ...activity, events: undefined }]))).not.toContain(
      "run_event_analysis",
    );
    expect(names(published([]))).not.toContain("run_event_analysis");
  });

  it("adds one prompt rule naming the event datasets, only when there are some", () => {
    const text = (mode: ChatMode) =>
      chatSetup(mode)
        .system.map((block) => block.text)
        .join("\n");
    expect(text(published([activity]))).toContain("use run_event_analysis on an event dataset");
    expect(text(published([activity]))).toContain('"entity":"userId"');
    expect(text(published([]))).not.toContain("run_event_analysis");
  });

  it("isn't offered, named or run on a dataset scoped by customer without data:all-customers", async () => {
    const scoped = {
      ...activity,
      endpoint: { ...activity.endpoint, tenant: { kind: "required", dimension: "tenantId" } },
    };
    const member = (allCustomers: boolean) =>
      ({ ...(published([scoped]) as object), allCustomers }) as unknown as ChatMode;
    const text = (mode: ChatMode) =>
      chatSetup(mode)
        .system.map((block) => block.text)
        .join("\n");
    expect(names(member(false))).not.toContain("run_event_analysis");
    expect(text(member(false))).not.toContain('"entity":"userId"');
    expect(names(member(true))).toContain("run_event_analysis");
    expect(text(member(true))).toContain('"entity":"userId"');
    const runQuery = vi.fn();
    const outcome = await runTool(
      {
        id: "t",
        name: "run_event_analysis",
        input: { dataset: "activity", title: "Signups", operation },
      },
      member(false),
      { runQuery },
      { contract: null },
    );
    expect(outcome.isError).toBe(true);
    expect(runQuery).not.toHaveBeenCalled();
  });

  it("shows an answer card that keeps the operation", async () => {
    const runQuery = vi.fn(async () => ({ ok: true as const, rows: [{ step: "signed_up" }] }));
    const outcome = await runTool(
      {
        id: "toolu_1",
        name: "run_event_analysis",
        input: { dataset: "activity", title: "Signups", operation },
      },
      published([activity]),
      { runQuery },
      { contract: null },
    );
    expect(outcome.isError).toBe(false);
    expect(runQuery).toHaveBeenCalledWith("activity", operation);
    expect(outcome.events).toEqual([
      {
        type: "answer",
        answer: expect.objectContaining({
          answerId: "toolu_1",
          dataset: "activity",
          event: { operation },
        }),
      },
    ]);
  });

  it("stops querying once the service is down this turn", async () => {
    const stage = { contract: null } as { contract: null; queriesDown?: boolean };
    const runQuery = vi.fn(async () => ({
      ok: false as const,
      status: 503,
      message: "down",
      category: "executor-unavailable" as const,
    }));
    const use = {
      id: "t",
      name: "run_event_analysis",
      input: { dataset: "activity", title: "Signups", operation },
    };
    const first = await runTool(use, published([activity]), { runQuery }, stage);
    expect(first.events).toEqual([{ type: "queries-unavailable" }]);
    expect(stage.queriesDown).toBe(true);
    await runTool(use, published([activity]), { runQuery }, stage);
    expect(runQuery).toHaveBeenCalledTimes(1);
  });
});

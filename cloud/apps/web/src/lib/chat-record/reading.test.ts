import type { ProtocolDeploymentContract } from "@hypequery/protocol";
import { describe, expect, it } from "vitest";

import type { StoredRecordEvent, StoredTurnRecord } from "./model";
import { readingOf } from "./reading";
import { buildResolverIndex } from "./resolver/index";
import { resolveQuestion } from "./resolver/resolve";

const contract = {
  datasets: [
    {
      name: "orders",
      dimensions: [
        { name: "country_region", type: "string", label: "Region" },
        { name: "created_at", type: "timestamp", label: "Order date" },
      ],
      measures: [
        {
          name: "gross_revenue",
          aggregation: "sum",
          label: "Gross revenue",
          synonyms: ["revenue"],
          description: "Order value before refunds",
          filters: [],
        },
        {
          name: "net_revenue",
          aggregation: "sum",
          label: "Net revenue",
          synonyms: ["revenue"],
          description: "Order value after refunds",
          filters: [],
        },
      ],
      filters: [],
    },
  ],
} as unknown as ProtocolDeploymentContract;

const index = buildResolverIndex({ contract, profile: {} });
const query = {
  measures: ["gross_revenue"],
  dimensions: ["country_region"],
  filters: [
    {
      kind: "comparison",
      operator: "eq",
      left: { kind: "reference", name: "country_region" },
      right: { kind: "literal", value: "EU" },
    },
  ],
};

let seq = 0;
const event = (kind: string, body: Record<string, unknown>, answerId: string | null = null) =>
  ({
    seq: ++seq,
    kind,
    answerId,
    actorId: null,
    body,
    at: "2026-11-22T10:00:00.000Z",
  }) as StoredRecordEvent;

function record(events: StoredRecordEvent[]): StoredTurnRecord {
  return {
    id: "record-1",
    projectId: "project-1",
    threadId: "thread-1",
    turnIndex: 3,
    surface: "published",
    actorKind: "member",
    actorId: "user-1",
    assistantRequestId: null,
    releaseIdentity: "release-1",
    activationRevision: "rev-1",
    draftId: null,
    context: {
      history: { messages: 6, contextTokens: 0, compactions: 0, turnsInWindow: [0, 1, 2] },
    },
    outcome: "answered",
    errorCode: null,
    inputTokens: 0,
    outputTokens: 0,
    creditMicros: 0,
    durationMs: 1,
    startedAt: "2026-11-22T10:00:00.000Z",
    completedAt: "2026-11-22T10:00:01.000Z",
    events,
  };
}

const turn = (interpretation?: Record<string, unknown>) =>
  record([
    event("resolver", { resolution: resolveQuestion(index, "Now revenue by region") }),
    event("query.attempt", { toolUseId: "toolu_1", outcome: "ok" }),
    event(
      "interpretation",
      {
        toolUseId: "toolu_1",
        status: interpretation ? "valid" : "absent",
        ...(interpretation ? { interpretation } : {}),
      },
      "toolu_1",
    ),
    event(
      "answer",
      {
        answerId: "toolu_1",
        dataset: "orders",
        query,
        chart: { labels: { country_region: "Region", gross_revenue: "Gross revenue" } },
      },
      "toolu_1",
    ),
  ]);

describe("readingOf", () => {
  const interpreted = turn({
    phrases: [
      { phrase: "revenue", candidate: "field:orders.gross_revenue" },
      { phrase: "region", candidate: "field:orders.country_region" },
    ],
    carriedFrom: [{ part: "country_region", turn: 1 }],
  });

  it("reads the query part by part, two readings and carried parts called out", () => {
    const reading = readingOf(interpreted, "toolu_1", { scores: true })!;
    expect(reading.parts.map((part) => [part.id, part.label, part.state])).toEqual([
      ["measure:gross_revenue", "Gross revenue", "two-readings"],
      ["dimension:country_region", "by Region", "plain"],
      ["filter:0", "Region = EU", "carried"],
    ]);
    expect(reading.parts[2]).toMatchObject({ carriedFrom: 0, source: "your earlier question" });
    expect(reading.summary).toBe(
      "orders · 1 query · Two readings for “revenue” · 1 part carried over",
    );
    expect(reading.weak).toBe(true);
  });

  it("carries the verified answer behind a reading, so an Editor can remove it", () => {
    const settled = buildResolverIndex({
      contract,
      profile: {},
      settled: [
        {
          id: "verified-1",
          source: "correction",
          question: "Revenue by region",
          phrase: "revenue",
          target: "field:orders.gross_revenue",
          number: 12,
        },
      ],
    });
    const plain = turn({
      phrases: [{ phrase: "revenue", candidate: "field:orders.gross_revenue" }],
    });
    // The resolver event, as the settled index resolves it, in the same place in the turn.
    const verified = record([
      {
        ...event("resolver", { resolution: resolveQuestion(settled, "Now revenue by region") }),
        seq: plain.events[0]!.seq,
      },
      ...plain.events.slice(1),
    ]);
    const [revenue] = readingOf(verified, "toolu_1", { scores: false })!.parts;
    expect(revenue).toMatchObject({
      verified: "correction",
      correction: 12,
      verifiedId: "verified-1",
    });
  });

  it("offers the other reading as the same query with it swapped in", () => {
    const [revenue] = readingOf(interpreted, "toolu_1", { scores: true })!.parts;
    expect(revenue!.matched).toBe("synonym “revenue” on orders.gross_revenue");
    expect(revenue!.alternatives).toEqual([
      expect.objectContaining({
        id: "field:orders.net_revenue",
        label: "Net revenue",
        score: expect.any(Number),
        query: { ...query, measures: ["net_revenue"] },
      }),
    ]);
  });

  it("badges where each part came from, what it checked, and how confident the match is", () => {
    const reading = readingOf(interpreted, "toolu_1", { scores: false })!;
    expect(reading.parts.map((part) => [part.id, part.origin])).toEqual([
      ["measure:gross_revenue", "defined"],
      ["dimension:country_region", "defined"],
      ["filter:0", "earlier"],
    ]);
    const [revenue] = reading.parts;
    expect(revenue).toMatchObject({ field: "orders.gross_revenue", confidence: "medium" });
    expect(revenue!.checks).toEqual([
      { source: "glossary", found: false },
      { source: "field", found: true, detail: "synonym “revenue” on orders.gross_revenue" },
    ]);
    expect(reading.dataset).toBe("orders");
    expect(reading.alsoRead).toEqual({ businessContext: false, earlierTurns: 3 });
  });

  it("calls a part nobody asked for a default", () => {
    const reading = readingOf(turn(), "toolu_1", { scores: false })!;
    expect(reading.parts[2]).toMatchObject({ state: "assumed", origin: "default" });
  });

  it("leaves every score out for members who aren't Editors", () => {
    const reading = readingOf(interpreted, "toolu_1", { scores: false })!;
    expect(JSON.stringify(reading)).not.toContain('"score"');
  });

  it("still reads an answer whose query has no interpretation, from the resolver alone", () => {
    const reading = readingOf(turn(), "toolu_1", { scores: false })!;
    expect(reading.interpretation).toBe("absent");
    expect(reading.parts[0]).toMatchObject({ id: "measure:gross_revenue", state: "two-readings" });
    // Nothing said the filter was asked for or carried: it is assumed.
    expect(reading.parts[2]).toMatchObject({ state: "assumed" });
  });

  it("is null for an answer the record doesn't have, or one nothing explains", () => {
    expect(readingOf(interpreted, "toolu_9", { scores: true })).toBeNull();
    const bare = record([
      event("answer", { answerId: "toolu_1", dataset: "orders", query }, "toolu_1"),
    ]);
    expect(readingOf(bare, "toolu_1", { scores: true })).toBeNull();
  });
});

describe("a dimension reached through a relationship", () => {
  const joinedContract = {
    datasets: [
      {
        name: "events",
        dimensions: [],
        measures: [
          { name: "active_users", aggregation: "count", label: "Active users", filters: [] },
        ],
        filters: [],
        relationships: [{ name: "account", target: "accounts" }],
      },
      {
        name: "accounts",
        dimensions: [{ name: "plan", type: "string", label: "Plan" }],
        measures: [],
        filters: [],
        relationships: [],
      },
    ],
  } as unknown as ProtocolDeploymentContract;
  const joinedIndex = buildResolverIndex({ contract: joinedContract, profile: {} });

  it("reads the question's word for it, though the query names it account.plan", () => {
    const resolution = resolveQuestion(joinedIndex, "Which plans have the most active users?");
    const plan = resolution.phrases.find((phrase) => phrase.text === "plans")!;
    expect(plan.candidates[0]).toMatchObject({
      id: "field:accounts.plan",
      joinedAs: ["field:events.account.plan"],
    });
    const reading = readingOf(
      record([
        event("resolver", { resolution }),
        event(
          "answer",
          {
            answerId: "toolu_1",
            dataset: "events",
            query: { measures: ["active_users"], dimensions: ["account.plan"] },
          },
          "toolu_1",
        ),
      ]),
      "toolu_1",
      { scores: false },
    )!;
    expect(reading.parts[1]).toMatchObject({
      id: "dimension:account.plan",
      phrase: "plans",
      // "plans" meets the label Plan through the stemmer: read from the question's words.
      origin: "inferred",
    });
  });
});

describe("dates the question names by year", () => {
  const yearly = {
    measures: ["gross_revenue"],
    by: "year",
    filters: [
      {
        kind: "comparison",
        operator: "gte",
        left: { kind: "reference", name: "created_at" },
        right: { kind: "literal", value: "2024-01-01" },
      },
      {
        kind: "comparison",
        operator: "lt",
        left: { kind: "reference", name: "created_at" },
        right: { kind: "literal", value: "2026-01-01" },
      },
    ],
  };
  const asked = (question: string) =>
    record([
      event("resolver", { resolution: resolveQuestion(index, question) }),
      event("query.attempt", { toolUseId: "toolu_1", outcome: "ok" }),
      event("interpretation", { toolUseId: "toolu_1", status: "absent" }, "toolu_1"),
      event(
        "answer",
        { answerId: "toolu_1", dataset: "orders", query: yearly, chart: {} },
        "toolu_1",
      ),
    ]);

  it("reads a bound as asked when the question names its year, the end as the year before", () => {
    const filters = readingOf(
      asked("How much revenue did we make in 2025, and why did it drop compared to 2024?"),
      "toolu_1",
      { scores: false },
    )!.parts.filter((part) => part.kind === "filter");
    expect(filters.map((part) => [part.state, part.phrase])).toEqual([
      ["plain", "2024"],
      ["plain", "2025"],
    ]);
    expect(filters.every((part) => part.origin !== "default")).toBe(true);
  });

  it("reads years side by side as asking by year, quoting them", () => {
    const grain = readingOf(
      asked("How much revenue did we make in 2025, and why did it drop compared to 2024?"),
      "toolu_1",
      { scores: false },
    )!.parts.find((part) => part.id === "grain")!;
    expect(grain).toMatchObject({ state: "plain", phrase: "2025, 2024" });
  });

  it("keeps a named range asked when the model also noted a time assumption, quoting it", () => {
    const lastMonth = {
      measures: ["gross_revenue"],
      filters: [
        {
          kind: "comparison",
          operator: "inDateRange",
          left: { kind: "reference", name: "created_at" },
          right: { kind: "literal", value: "last month" },
        },
      ],
    };
    const turn = record([
      event("resolver", { resolution: resolveQuestion(index, "Revenue last month") }),
      event("query.attempt", { toolUseId: "toolu_1", outcome: "ok" }),
      event(
        "interpretation",
        {
          toolUseId: "toolu_1",
          status: "valid",
          interpretation: {
            phrases: [],
            assumptions: [{ part: "timeRange", value: "Calendar month in UTC", source: "model" }],
          },
        },
        "toolu_1",
      ),
      event(
        "answer",
        { answerId: "toolu_1", dataset: "orders", query: lastMonth, chart: {} },
        "toolu_1",
      ),
    ]);
    const filter = readingOf(turn, "toolu_1", { scores: false })!.parts.find(
      (part) => part.kind === "filter",
    )!;
    expect(filter).toMatchObject({ state: "plain", phrase: "last month" });
  });

  it("still marks a bound the question doesn't name as the assistant's choice", () => {
    const filters = readingOf(asked("How much revenue did we make?"), "toolu_1", {
      scores: false,
    })!.parts.filter((part) => part.kind === "filter");
    expect(filters.map((part) => part.state)).toEqual(["assumed", "assumed"]);
  });
});

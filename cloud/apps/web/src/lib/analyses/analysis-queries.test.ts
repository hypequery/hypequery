import { describe, expect, it, vi } from "vitest";
import {
  OFFERED_GRAINS,
  QUERY_GRAINS,
  tileQuerySchema,
} from "@hypequery/embed/internal/dashboard-lib/document";
import { SERVED_GRAINS } from "@/lib/contracts";
import { CONTRACT_V2_FIXTURE, CONTRACT_V3_FIXTURE } from "@/lib/contracts/contracts.fixtures";
import { chatSetup } from "@/lib/assistant/prompts";
import { embedChatSystemPrompt } from "@/lib/embed-chat/loop";
import {
  CHAT_QUERY_FIELDS,
  QUERY_INPUT_SHAPE,
  RUN_QUERY_TOOL,
  runQueryInputSchema,
  runQueryTool,
} from "./run-query";
import { QUERY_PATTERN_RULE, QUERY_PATTERNS } from "./query-patterns";
import { queryFeaturesFor } from "./query-features";

const queryOf = (input: unknown) =>
  runQueryInputSchema.shape.query.safeParse(input) as { success: boolean; error?: unknown };

describe("chat queries take Core's analysis fields", () => {
  it("serve exactly the fields and grains the capabilities table gives chat", () => {
    const keys = (shape: object) => Object.keys(shape).sort();
    expect(keys(tileQuerySchema.shape)).toEqual([...CHAT_QUERY_FIELDS].sort());
    expect(keys(QUERY_INPUT_SHAPE.properties)).toEqual([...CHAT_QUERY_FIELDS].sort());
    expect([...OFFERED_GRAINS]).toEqual([...SERVED_GRAINS.chat]);
    expect(QUERY_INPUT_SHAPE.properties.by.enum).toEqual(SERVED_GRAINS.chat);
  });

  it("keeps stored minute and hour tiles valid while chat offers day to year", () => {
    expect(QUERY_GRAINS).toContain("minute");
    expect(QUERY_GRAINS).toContain("hour");
    expect(tileQuerySchema.safeParse({ measures: ["revenue"], by: "hour" }).success).toBe(true);
    expect(queryOf({ measures: ["revenue"], by: "hour" }).success).toBe(false);
    expect(queryOf({ measures: ["revenue"], by: "day" }).success).toBe(true);
  });

  it("validates every pattern the prompts teach", () => {
    for (const pattern of QUERY_PATTERNS)
      expect({ ask: pattern.ask, ok: queryOf(pattern.example).success }).toEqual({
        ask: pattern.ask,
        ok: true,
      });
  });

  it("validates the worked examples in the tool schema's descriptions", () => {
    const json = (text: string) => JSON.parse(`{${text}}`) as Record<string, unknown>;
    const describe = (field: "calculations" | "limitBy") =>
      QUERY_INPUT_SHAPE.properties[field].description.split(/MoM %: |region: /)[1]!;
    expect(queryOf({ measures: ["revenue"], ...json(describe("calculations")) }).success).toBe(
      true,
    );
    expect(
      queryOf({
        dimensions: ["region", "product"],
        measures: ["revenue"],
        ...json(describe("limitBy")),
      }).success,
    ).toBe(true);
    const other = QUERY_INPUT_SHAPE.properties.other.description.split(": ")[1]!;
    expect(
      queryOf({ dimensions: ["country"], measures: ["revenue"], other: JSON.parse(other) }).success,
    ).toBe(true);
  });

  it("offers the model derive, not the compare and topN stopgaps", () => {
    expect(JSON.stringify(QUERY_INPUT_SHAPE.properties.transforms)).not.toMatch(/"compare"|"topN"/);
    expect(RUN_QUERY_TOOL.description).toContain("and/or/not groups and relative dates");
  });

  it("gives every release the extension 2 query grammar", () => {
    expect(queryFeaturesFor(CONTRACT_V2_FIXTURE)).toEqual({ extension: 2, calculations: true });
    expect(queryFeaturesFor(CONTRACT_V3_FIXTURE)).toEqual({ extension: 2, calculations: true });
    expect(queryFeaturesFor(null)).toEqual({ extension: 2, calculations: true });
  });
});

describe("run_query with calculations", () => {
  const momInput = {
    dataset: "orders",
    title: "Revenue, month on month",
    query: {
      measures: ["revenue"],
      by: "month",
      calculations: [{ name: "mom", compare: { to: "previousPeriod", measures: ["revenue"] } }],
    },
  };

  it("sends them to the semantic layer as asked, and draws their columns", async () => {
    const runQuery = vi.fn(async () => ({
      ok: true as const,
      rows: [{ period: "2026-01-01", revenue: 10, revenue_change_pct: 0.1 }],
    }));
    const outcome = await runQueryTool("toolu_1", momInput, runQuery);
    expect(runQuery).toHaveBeenCalledWith("orders", momInput.query);
    expect(outcome.isError).toBe(false);
    // One chart: revenue, its previous month dashed, and the % change (AN-V1).
    // The absolute change, the gap between the two lines, stays in the table.
    expect(outcome.answer?.chart.y).toEqual(["revenue", "revenue_previous", "revenue_change_pct"]);
    expect(outcome.answer?.chart.previous).toEqual({
      revenue_previous: { of: "revenue", period: "previous month" },
    });
    expect(outcome.answer?.chart.formats?.revenue_change_pct).toEqual({
      kind: "percent",
      decimals: 1,
      signed: true,
      fraction: true,
    });
  });

  it("refuses an invalid calculation before running, with Core's reason", async () => {
    const runQuery = vi.fn();
    const outcome = await runQueryTool(
      "toolu_1",
      { ...momInput, query: { ...momInput.query, by: undefined } },
      runQuery,
    );
    expect(outcome.isError).toBe(true);
    expect(outcome.content).toContain(
      "query.calculations.0.compare: Not valid here: shift, window and compare need `by`",
    );
    expect(runQuery).not.toHaveBeenCalled();
  });

  it("refuses them by name on a release that doesn't run them", async () => {
    const runQuery = vi.fn();
    const outcome = await runQueryTool("toolu_1", momInput, runQuery, undefined, {
      extension: 1,
      calculations: false,
    });
    expect(outcome.isError).toBe(true);
    expect(outcome.content).toContain(
      "query.calculations: calculations needs a release on deployment contract 3",
    );
    expect(runQuery).not.toHaveBeenCalled();
  });

  it("refuses grains chat doesn't serve", () => {
    expect(queryOf({ measures: ["revenue"], by: "hour" }).success).toBe(false);
  });
});

describe("transforms over a capped result", () => {
  const compare = {
    op: "compare",
    periodField: "period",
    current: "2026-02-01",
    previous: "2026-01-01",
    measures: ["revenue"],
  };
  const capped = async () => ({
    ok: true as const,
    rows: [
      { period: "2026-01-01", revenue: 10 },
      { period: "2026-02-01", revenue: 12 },
    ],
    page: { limit: 10_000, offset: 0, hasMore: true },
  });

  it("tells the model the figures come from the first rows, and that the transform is deprecated", async () => {
    const outcome = await runQueryTool(
      "toolu_1",
      {
        dataset: "orders",
        title: "Revenue, this month vs last",
        query: { measures: ["revenue"], by: "month", transforms: [compare] },
      },
      capped,
    );
    expect(outcome.isError).toBe(false);
    const [note, json] = outcome.content.split("\n");
    expect(note).toContain("the compare and topN transforms are deprecated");
    expect(JSON.parse(json!).warning).toBe(
      "Calculated from the first 2 rows only: more rows matched, so the comparisons and rankings may be incomplete.",
    );
  });

  it("says nothing for derive, which works row by row", async () => {
    const outcome = await runQueryTool(
      "toolu_1",
      {
        dataset: "orders",
        title: "Revenue per order",
        query: {
          measures: ["revenue", "orders"],
          transforms: [
            { op: "derive", name: "per", operator: "divide", left: "revenue", right: "orders" },
          ],
        },
      },
      capped,
      undefined,
      // Derive is for contract 2 releases, which run no calculations.
      { extension: 1, calculations: false },
    );
    expect(JSON.parse(outcome.content)).not.toHaveProperty("warning");
    expect(outcome.content).not.toContain("deprecated");
  });
});

describe("the prompts' pattern table", () => {
  it("is in the Production and embedded prompts, and no longer sends comparisons to transforms", () => {
    const published = {
      kind: "published",
      contract: { datasets: [] },
      businessProfile: {},
      allCustomers: true,
    } as unknown as Parameters<typeof chatSetup>[0];
    const production = chatSetup(published).system[0]!.text;
    const embedded = embedChatSystemPrompt({ datasets: [] } as unknown as Parameters<
      typeof embedChatSystemPrompt
    >[0]);
    for (const prompt of [production, embedded]) {
      expect(prompt).toContain(QUERY_PATTERN_RULE);
      expect(prompt).not.toContain("use query transforms");
      // The other answer rules stay.
      expect(prompt).toContain("Describe only what a card's query returns");
      expect(prompt).toContain("display=inspect");
    }
    expect(QUERY_PATTERN_RULE).toContain("top N per group: limitBy");
    expect(QUERY_PATTERN_RULE).toContain('"X or Y", "not X": a logical or / not filter');
    // One chart with a line per measure, and comparisons drawn (AN-V1).
    expect(QUERY_PATTERN_RULE).toContain(
      "one chart (lines over time, bars across categories): chart.layout overlay",
    );
    expect(QUERY_PATTERN_RULE).toContain("set chart.compare");
  });
});

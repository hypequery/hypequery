import { describe, expect, it } from "vitest";
import type { DiscoveredSchema } from "@hypequery/onboard-engine/introspection";
import { sourceRowSafetyIssue } from "./source-row-safety";

const schema = {
  database: "analytics",
  truncated: false,
  tables: [
    {
      name: "daily_active_users",
      engine: "SharedAggregatingMergeTree",
      supported: true,
      columns: [
        { name: "day", type: "Date", supported: true },
        { name: "events", type: "SimpleAggregateFunction(sum, UInt64)", supported: true },
        { name: "peak", type: "SimpleAggregateFunction(max, UInt64)", supported: true },
      ],
    },
  ],
} as unknown as DiscoveredSchema;

describe("raw totals over aggregating tables", () => {
  it("allows summing a SimpleAggregateFunction(sum) column, whose partial sums add up", () => {
    expect(
      sourceRowSafetyIssue(schema, "daily_active_users", "events", "sum", "events"),
    ).toBeUndefined();
  });
  it("still holds counts, averages and sums over other columns", () => {
    for (const [aggregation, column] of [
      ["count", "events"],
      ["avg", "events"],
      ["sum", "peak"],
      ["sum", null],
    ] as const)
      expect(
        sourceRowSafetyIssue(schema, "daily_active_users", "m", aggregation, column),
      ).toContain("Hold this measure");
  });
});

describe("versioned tables read as current rows", () => {
  const versioned = {
    ...schema,
    tables: [
      ...schema.tables,
      { name: "users", engine: "ReplicatedReplacingMergeTree", supported: true, columns: [] },
    ],
  } as unknown as DiscoveredSchema;
  it("holds raw totals, and lets them through once the dataset resolves its rows", () => {
    expect(sourceRowSafetyIssue(versioned, "users", "users", "count", null)).toContain(
      "Hold this measure",
    );
    expect(sourceRowSafetyIssue(versioned, "users", "users", "count", null, true)).toBeUndefined();
  });
  it("never lets FINAL stand in for merging aggregate states", () => {
    expect(
      sourceRowSafetyIssue(versioned, "daily_active_users", "m", "count", "events", true),
    ).toContain("Hold this measure");
  });
});

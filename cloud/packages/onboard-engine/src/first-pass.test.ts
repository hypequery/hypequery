import { describe, expect, it } from "vitest";
import type { DiscoveredSchema, DiscoveredTable } from "./introspection";
import { analyseFirstPass } from "./first-pass";
const table = (name: string, rows = 100): DiscoveredTable => ({
  name,
  rows,
  supported: true,
  comment: "",
  sortingKey: "id",
  columns: [{ name: "id", type: "UInt64", supported: true, comment: "" }],
});
const versioned = (name: string, rows = 100): DiscoveredTable => ({
  ...table(name, rows),
  engine: "ReplacingMergeTree",
});
const schema = (tables: readonly DiscoveredTable[]): DiscoveredSchema => ({
  database: "hq_saas",
  tables,
  truncated: false,
});

describe("first pass", () => {
  it("flags versioned tenants/subscriptions in business terms, and leaves invoice statuses alone", () => {
    const discovered = schema([
      { ...table("tenants"), engine: "SharedReplacingMergeTree" },
      { ...table("subscriptions"), engine: "ReplacingMergeTree" },
      {
        ...table("invoices"),
        columns: [
          ...table("invoices").columns,
          {
            name: "status",
            type: "String",
            supported: true,
            comment: "",
            stats: { distinct: 3, samples: ["draft", "void", "paid"] },
          },
        ],
      },
    ]);
    const analysis = analyseFirstPass(discovered);
    expect(
      analysis.findings.filter((item) => item.kind === "versioned").map((item) => item.table),
    ).toEqual(["tenants", "subscriptions"]);
    // Status columns are dimensions, not findings to answer.
    expect(analysis.findings.some((item) => item.kind === "statuses")).toBe(false);
    expect(analysis.findings.every((item) => !item.finding.includes("ReplacingMergeTree"))).toBe(
      true,
    );
  });
  it("says versions are kept by design and the app reads the latest, without engine terms", () => {
    const [finding] = analyseFirstPass(schema([versioned("subscriptions")])).findings;
    expect(finding?.finding).toBe(
      "subscriptions keeps every version of a record; I'll read only the latest one.",
    );
    expect(finding?.finding).not.toMatch(/merge|MergeTree|part/i);
  });
  it("reads metadata only: duplicate checks run later on the chosen tables", () => {
    const analysis = analyseFirstPass(schema([versioned("a", 1_000_000)]));
    expect(analysis.queries).toBe(0);
    expect(analysis.findings.some((item) => item.kind === "grain")).toBe(false);
  });
  it("flags opaque aggregate states, not SimpleAggregateFunction columns", () => {
    const column = (type: string) => ({ name: "v", type, supported: true, comment: "" });
    const kinds = (input: DiscoveredTable) =>
      analyseFirstPass(schema([input])).findings.map((item) => item.kind);
    expect(kinds({ ...table("a"), columns: [column("AggregateFunction(uniq, UUID)")] })).toContain(
      "aggregate-state",
    );
    expect(kinds({ ...table("b"), engine: "SharedAggregatingMergeTree" })).toContain(
      "aggregate-state",
    );
    expect(
      kinds({ ...table("c"), columns: [column("SimpleAggregateFunction(sum, UInt64)")] }),
    ).not.toContain("aggregate-state");
  });
});

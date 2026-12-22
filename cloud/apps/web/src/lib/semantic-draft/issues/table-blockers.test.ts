import { describe, expect, it } from "vitest";
import type { DiscoveredSchema, DiscoveredTable } from "@hypequery/onboard-engine/introspection";
import { setupTables } from "@/lib/semantic-draft/setup/setup";
import { feedsDiscoveredTable, tableBlocker } from "./table-blockers";

const column = (name: string, type: string) => ({ name, type, comment: "", supported: true });
const table = (name: string, engine: string, columns = [column("id", "UInt64")], extra = {}) =>
  ({
    name,
    comment: "",
    supported: true,
    engine,
    engineMetadata: { family: engine.replace(/^(?:Shared|Replicated)/, ""), ...extra },
    columns,
  }) as DiscoveredTable;

describe("tables the app can't model yet", () => {
  it("reads mergeable stored states with merge measures, and blocks only unmergeable ones", () => {
    expect(
      tableBlocker(
        table("dau", "SharedAggregatingMergeTree", [
          column("users", "AggregateFunction(uniq, Nullable(UUID))"),
        ]),
      ),
    ).toBeUndefined();
    expect(
      tableBlocker(
        table("latency", "AggregatingMergeTree", [
          column("p90", "AggregateFunction(quantile(0.9), Float64)"),
        ]),
      ),
    ).toMatch(/pre-calculated results/);
    expect(
      tableBlocker(
        table("sums", "AggregatingMergeTree", [
          column("events", "SimpleAggregateFunction(sum, UInt64)"),
        ]),
      ),
    ).toBeUndefined();
  });
  it("models versioned tables as current rows unless their engine rules couldn't be read", () => {
    expect(tableBlocker(table("subscriptions", "SharedReplacingMergeTree"))).toBeUndefined();
    expect(tableBlocker(table("ledger", "CollapsingMergeTree"))).toMatch(/several versions/);
    expect(
      tableBlocker(table("ledger", "CollapsingMergeTree", undefined, { signColumn: "sign" })),
    ).toBeUndefined();
    expect(tableBlocker(table("events", "MergeTree"))).toBeUndefined();
  });
  it("doesn't offer a materialized view that only fills a discovered table", () => {
    const target = table("daily_active_users", "AggregatingMergeTree", [column("day", "Date")]);
    const feeding = table("daily_active_users_mv", "MaterializedView", [], {
      target: "daily_active_users",
    });
    const inner = table("inner_mv", "MaterializedView", [column("day", "Date")]);
    const schema = {
      database: "analytics",
      truncated: false,
      tables: [target, feeding, inner],
    } as DiscoveredSchema;
    expect(feedsDiscoveredTable(schema, feeding)).toBe(true);
    expect(feedsDiscoveredTable({ ...schema, tables: [feeding] }, feeding)).toBe(false);
    expect(setupTables(schema).map((item) => item.name)).toEqual([
      "daily_active_users",
      "inner_mv",
    ]);
  });
});

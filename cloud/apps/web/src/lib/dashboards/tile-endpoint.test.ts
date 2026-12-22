import { describe, expect, it, vi } from "vitest";
import { runMemoryQuery, type MemoryDataset } from "@/lib/dashboards/memory-dataset.fixture";
import { memoryTileStore, tileCache } from "@/lib/dashboards/tile-cache";
import type { RuntimeQuery } from "@/lib/dashboards/tile-runner";
import { runDashboardTile } from "./tile-endpoint";

const dimension = (name: string, type = "string") => ({
  name,
  type,
  source: { kind: "column", column: name },
  filterable: true,
  groupable: true,
});
const deployment = {
  datasets: [
    {
      name: "orders",
      endpoint: { path: "/api/orders" },
      timeField: "day",
      dimensions: [dimension("region"), dimension("day", "timestamp")],
      measures: [{ name: "revenue", aggregation: "sum", field: "revenue", filters: [] }],
      filters: [{ name: "region", field: "region", operators: ["eq"] }],
      relationships: [],
    },
  ],
};
const memory: MemoryDataset = {
  rows: [
    { region: "EMEA", day: "2024-01-01T00:00:00.000Z", revenue: 10 },
    { region: "APAC", day: "2024-01-02T00:00:00.000Z", revenue: 20 },
  ],
  measures: { revenue: { kind: "sum", field: "revenue" } },
  filters: { region: "region" },
  time: "day",
};
const tile = {
  id: "t1",
  title: "Revenue by region",
  dataset: "orders",
  query: { dimensions: ["region"], measures: ["revenue"] },
  chart: { type: "bar", x: "region", y: ["revenue"] },
};

describe("member dashboard tile cache", () => {
  // Security assessment 2026-12: members' tiles run with their app role as
  // the principal's role, which a dataset's access roles can gate, but the
  // cache key left the role out: one role was served another's cached rows.
  it("shares a cached tile only between members with the same role", async () => {
    const cache = tileCache(memoryTileStore());
    const runFor = async (role: string) => {
      const run = vi.fn(async (_dataset: string, query: RuntimeQuery) => {
        const outcome = runMemoryQuery(memory, query);
        if (!outcome.ok) throw new Error(outcome.message);
        return { ok: true as const, rows: outcome.rows } as never;
      });
      const outcome = await runDashboardTile({
        tile: tile as never,
        display: tile as never,
        body: { view: { filters: [] } } as never,
        role,
        active: { deployment, activationRevision: "rev-1" } as never,
        run,
        cache,
        target: { project: "acme", environment: "production" },
        now: new Date("2024-02-01T00:00:00Z"),
      });
      expect(outcome.ok, JSON.stringify(outcome)).toBe(true);
      return run;
    };

    expect(await runFor("owner")).toHaveBeenCalled();
    expect(await runFor("owner")).not.toHaveBeenCalled();
    expect(await runFor("analyst")).toHaveBeenCalled();
  });
});

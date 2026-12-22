import type { ProtocolDeploymentContract } from "@hypequery/protocol";
import { describe, expect, it } from "vitest";
import { newAnalysis } from "@/lib/analyses/operations";
import { describeDashboardChange } from "./describe";
import { dashboardDefaultsResult, DEFAULT_DATE_RANGE } from "./defaults";

const deployment = {
  datasets: [
    {
      name: "subscriptions",
      timeField: "createdAt",
      dimensions: [
        { name: "plan", type: "string", groupable: true },
        { name: "createdAt", type: "timestamp", groupable: true },
      ],
      measures: [{ name: "mrr", aggregation: "sum", filters: [] }],
      filters: [
        { name: "plan", field: "plan", operators: ["eq", "in"] },
        { name: "created", field: "createdAt", operators: ["gte", "lt"] },
      ],
    },
    {
      name: "tenants",
      dimensions: [],
      measures: [{ name: "account_count", aggregation: "count", filters: [] }],
      filters: [],
    },
  ],
} as unknown as ProtocolDeploymentContract;
/** The member may query every dataset. */
const allowed = new Set(deployment.datasets.map((dataset) => String(dataset.name)));
const withDefaults = (document: Parameters<typeof dashboardDefaultsResult>[0]) =>
  dashboardDefaultsResult(document, deployment, allowed).document;

const trend = {
  id: "mrr",
  title: "MRR by month",
  dataset: "subscriptions",
  query: { measures: ["mrr"], by: "month" as const },
  chart: { type: "line" as const },
};
const kpi = {
  id: "accounts",
  title: "Accounts",
  dataset: "tenants",
  query: { measures: ["account_count"] },
  chart: { type: "kpi" as const },
};

function built(tiles: Parameters<typeof newAnalysis>[1], setup = {}) {
  const parsed = newAnalysis("MRR overview", tiles, setup);
  if (!parsed.success) throw parsed.error;
  return parsed.data;
}

describe("a new dashboard's defaults", () => {
  it("opens trends on the last 12 months, and point-in-time tiles with no range", () => {
    expect(withDefaults(built([trend, kpi])).dateRange).toEqual(DEFAULT_DATE_RANGE);
    expect(withDefaults(built([kpi])).dateRange).toBeUndefined();
  });

  it("keeps the range the assistant chose", () => {
    const chosen = built([trend], { dateRange: { preset: "year-to-date" } });
    expect(withDefaults(chosen).dateRange).toEqual({
      preset: "year-to-date",
    });
  });

  it("pins only filters some tile's dataset declares", () => {
    const pinned = built([trend, kpi], { pinnedFilters: ["plan", "region", "plan"] });
    expect(withDefaults(pinned).pinnedFilters).toEqual(["plan"]);
    const none = built([kpi], { pinnedFilters: ["plan"] });
    expect(withDefaults(none)).not.toHaveProperty("pinnedFilters");
  });

  it("reports saved filter coverage and every dropped request", () => {
    const document = built([trend, kpi], { pinnedFilters: ["plan", "region"] });
    const [mrr, accounts] = document.tiles;
    const result = dashboardDefaultsResult(document, deployment, allowed);
    expect(result.filterCoverage).toEqual([
      {
        filter: "plan",
        appliesTo: [{ id: mrr?.id, title: "MRR by month" }],
        skipped: [{ id: accounts?.id, title: "Accounts" }],
        ignored: [],
      },
    ]);
    expect(result.warnings).toEqual([
      'Filter "region" was not saved because none of the dashboard\'s datasets supports it.',
    ]);
  });

  it("says which tiles the date range bounds, and which have no time to bound", () => {
    const document = built([trend, kpi], { dateRange: { preset: "year-to-date" } });
    const [mrr, accounts] = document.tiles;
    expect(dashboardDefaultsResult(document, deployment, allowed).dateCoverage).toEqual({
      appliesTo: [{ id: mrr?.id, title: "MRR by month" }],
      noTimeField: [{ id: accounts?.id, title: "Accounts" }],
      ignored: [],
    });
    expect(dashboardDefaultsResult(built([kpi]), deployment, allowed)).not.toHaveProperty(
      "dateCoverage",
    );
  });

  it("reports the reach of a set filter that isn't pinned", () => {
    const document = {
      ...built([trend, kpi]),
      filters: [{ filter: "plan", operator: "eq" as const, value: "pro" }],
    };
    expect(dashboardDefaultsResult(document, deployment, allowed).filterCoverage).toMatchObject([
      { filter: "plan", appliesTo: [{ title: "MRR by month" }], skipped: [{ title: "Accounts" }] },
    ]);
  });

  it("reports an any-of group's reach as one entry, skipped whole where a condition can't apply", () => {
    const document = {
      ...built([trend, kpi]),
      filters: [
        {
          any: [
            { filter: "plan", operator: "eq" as const, value: "pro" },
            { filter: "created", operator: "gte" as const, value: "2026-01-01" },
          ],
        },
      ],
    };
    const result = dashboardDefaultsResult(document, deployment, allowed);
    expect(result.filterCoverage).toMatchObject([
      {
        filter: "plan or created",
        appliesTo: [{ title: "MRR by month" }],
        skipped: [{ title: "Accounts" }],
      },
    ]);
    expect(
      describeDashboardChange(built([trend, kpi]), document).map((line) => line.text),
    ).toContain("Filters: plan or created");
  });

  it("tells apart tiles that share a title by id", () => {
    const document = built([trend, kpi, kpi], { pinnedFilters: ["plan"] });
    const [, first, second] = document.tiles;
    expect(first?.id).not.toEqual(second?.id);
    const ignoring = {
      ...document,
      tiles: document.tiles.map((tile) =>
        tile === second ? { ...tile, ignoreFilters: ["plan"] } : tile,
      ),
    };
    const [coverage] = dashboardDefaultsResult(ignoring, deployment, allowed).filterCoverage;
    expect(coverage?.skipped).toEqual([{ id: first?.id, title: "Accounts" }]);
    expect(coverage?.ignored).toEqual([{ id: second?.id, title: "Accounts" }]);
  });

  it("reports a tile whose own or group reads the filter's field as keeping its own", () => {
    const proOrTeam = {
      ...trend,
      id: "pro",
      title: "Pro or team MRR",
      query: {
        ...trend.query,
        filters: [
          {
            kind: "logical" as const,
            operator: "or" as const,
            operands: ["pro", "team"].map((value) => ({
              kind: "comparison" as const,
              operator: "eq" as const,
              left: { kind: "reference" as const, name: "plan" },
              right: { kind: "literal" as const, value },
            })),
          },
        ],
      },
    };
    const result = dashboardDefaultsResult(
      built([trend, proOrTeam], { pinnedFilters: ["plan"] }),
      deployment,
      allowed,
    );
    expect(result.filterCoverage).toEqual([
      {
        filter: "plan",
        appliesTo: [{ id: expect.any(String), title: "MRR by month" }],
        skipped: [],
        ignored: [],
        overridden: [{ id: expect.any(String), title: "Pro or team MRR" }],
      },
    ]);
  });

  it("names the range and the filters on the bar on the change card", () => {
    const document = withDefaults(built([trend], { pinnedFilters: ["plan"] }));
    expect(describeDashboardChange(null, document).map((line) => line.text)).toEqual([
      "Tile: MRR by month",
      "Date range: last 12 months",
      "Filters on the bar: plan",
    ]);
  });
});

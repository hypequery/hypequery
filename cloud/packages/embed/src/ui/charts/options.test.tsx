// @vitest-environment jsdom
import { cloneElement, isValidElement, type ReactNode } from "react";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { CHART_KINDS, type ChartOption } from "../../charts/kinds";
import type { ChartSpec, ChartType } from "../../protocol";
import { AnswerChart } from "./answer-chart";

/**
 * Every option the editor offers for a chart type changes what that type
 * draws. An option that does nothing reads as a broken editor, and nothing
 * else notices: the option saves, and the chart draws.
 */

// jsdom lays nothing out, so a responsive chart would be 0 wide: draw it at a fixed size.
vi.mock("recharts", async (original) => {
  const recharts = await original<typeof import("recharts")>();
  return {
    ...recharts,
    ResponsiveContainer: ({ children, height }: { children: ReactNode; height: number }) =>
      isValidElement(children)
        ? cloneElement(children as React.ReactElement<{ width: number; height: number }>, {
            width: 900,
            height,
          })
        : null,
  };
});
// Values are written once a chart has drawn in: at once, for a reader who prefers less motion.
beforeAll(() =>
  vi.stubGlobal("matchMedia", () => ({
    matches: true,
    addEventListener() {},
    removeEventListener() {},
  })),
);
afterAll(() => vi.unstubAllGlobals());
afterEach(cleanup);

const PLANS = ["free", "pro", "team"];
const REGIONS = ["EU", "US", "APAC", "LATAM"];
/** Neither largest nor smallest first, so either order moves them. */
const REVENUE = [310, 120, 480, 90];
const split = REGIONS.flatMap((region, r) =>
  PLANS.map((plan, p) => ({ region, plan, revenue: REVENUE[r]! + p * 37, orders: r * 3 + p + 1 })),
);
const byRegion = REGIONS.map((region, r) => ({
  region,
  revenue: REVENUE[r]!,
  orders: [3, 9, 2, 7][r]!,
}));
const byMonth = Array.from({ length: 30 }, (_, month) => ({
  period: new Date(Date.UTC(2020, month, 1)).toISOString().slice(0, 10),
  revenue: 100 + ((month * 37) % 90),
  orders: 3 + (month % 5),
}));

/** A chart of each type, as the editor would build it, and its rows. */
const DRAWN: Record<
  Exclude<ChartType, "kpi">,
  { spec: ChartSpec; rows: Record<string, unknown>[] }
> = {
  line: { spec: { type: "line", x: "period", y: ["revenue", "orders"] }, rows: byMonth },
  area: { spec: { type: "area", x: "period", y: ["revenue", "orders"] }, rows: byMonth },
  combo: { spec: { type: "combo", x: "period", y: ["revenue", "orders"] }, rows: byMonth },
  bar: { spec: { type: "bar", x: "region", y: ["revenue"] }, rows: byRegion },
  "stacked-bar": {
    spec: { type: "stacked-bar", x: "region", y: ["revenue"], series: "plan" },
    rows: split,
  },
  pie: { spec: { type: "pie", x: "region", y: ["revenue"] }, rows: byRegion },
  donut: { spec: { type: "donut", x: "region", y: ["revenue"] }, rows: byRegion },
  funnel: { spec: { type: "funnel", x: "region", y: ["revenue"] }, rows: byRegion },
  heatmap: { spec: { type: "heatmap", x: "region", y: ["revenue"], series: "plan" }, rows: split },
  pivot: { spec: { type: "pivot", x: "region", y: ["revenue"], series: "plan" }, rows: split },
  table: { spec: { type: "table" }, rows: split },
};

/** Settings each group of options can make, all unlike the default. */
const SETTINGS: Partial<Record<ChartOption, Partial<ChartSpec>[]>> = {
  legend: [{ display: { legend: "top" } }],
  axes: [
    { display: { xAxis: { show: false } } },
    { display: { yAxis: { show: false } } },
    { display: { xAxis: { title: "Where" } } },
    { display: { yAxis: { title: "How much" } } },
    { display: { yAxis: { max: 5_000 } } },
  ],
  grid: [
    { display: { grid: "both" } },
    { display: { grid: "none" } },
    { display: { gridStyle: "dotted" } },
  ],
  lines: [
    { display: { curve: "step" } },
    { display: { lineStyle: "dashed" } },
    { display: { lineWidth: 4 } },
    { display: { markers: "on" } },
  ],
  // Every type but a heatmap leaves values off until asked.
  labels: [{ display: { dataLabels: true } }],
  categories: [{ display: { order: "value-asc" } }, { display: { topN: 2 } }],
  table: [
    { table: { totals: "top" } },
    { table: { border: "none" } },
    { table: { pageSize: 2 } },
    { table: { density: "compact" } },
  ],
};
const markup = (spec: ChartSpec, rows: Record<string, unknown>[]) => {
  const { container, unmount } = render(
    <AnswerChart
      spec={spec}
      rows={rows}
      title="Revenue"
      grain={spec.x === "period" ? "month" : undefined}
    />,
  );
  // Ids are new for every chart.
  const html = container.innerHTML.replace(/(id|clip-path|for)="[^"]*"/g, "");
  unmount();
  return html;
};

describe("an option the editor offers", () => {
  const cases = Object.entries(DRAWN).flatMap(([type, { spec, rows }]) =>
    CHART_KINDS[type as ChartType].options.flatMap((option) =>
      (SETTINGS[option] ?? []).map((setting) => ({
        type,
        option,
        name: `${type}: ${JSON.stringify(setting)}`,
        spec,
        rows,
        setting,
      })),
    ),
  );
  // A heatmap writes its few values by itself, and time runs in order whatever the chart.
  const expected = cases.filter(
    ({ type, option }) =>
      !(type === "heatmap" && option === "labels") &&
      !(type === "combo" && option === "categories"),
  );
  it.each(expected)("$name changes the chart", ({ spec, rows, setting }) => {
    expect(markup({ ...spec, ...setting }, rows)).not.toBe(markup(spec, rows));
  });

  it("turns a heatmap's own values off", () => {
    const { spec, rows } = DRAWN.heatmap;
    expect(markup({ ...spec, display: { dataLabels: false } }, rows)).not.toBe(markup(spec, rows));
  });

  it("orders a combo's categories", () => {
    const spec: ChartSpec = { type: "combo", x: "region", y: ["revenue", "orders"] };
    expect(markup({ ...spec, display: { order: "value-asc" } }, byRegion)).not.toBe(
      markup(spec, byRegion),
    );
  });
});

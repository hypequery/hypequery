// @vitest-environment jsdom
import { cloneElement, isValidElement, type ReactNode } from "react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { cleanup, render } from "@testing-library/react";
import type { ChartSpec, ColumnRule } from "../../protocol";
import { AnswerChart } from "./answer-chart";
import { cartesianLayout, drawsSeparately, referenceValue, rightAxisOf } from "./cartesian-layout";
import { cellPaint, columnRange } from "./conditional";
import { kpiDeltas, kpiRow } from "./kpi";
import { comparedChart, comparedQuery } from "../dashboard/lib/tile-query";

/*
 * Charts that compare (AN-V1, AN-V2): several values on one chart with a
 * second axis, an earlier period dashed beside its measure, a number's
 * change, reference lines and table colour rules. Each renderer test ends in
 * a snapshot of what was drawn: the marks, axes and labels for charts (not
 * Recharts' markup, which carries generated ids), the HTML for numbers and
 * tables.
 */

// jsdom lays nothing out, so a responsive chart would be 0 wide: draw it at a fixed size.
vi.mock("recharts", async (original) => {
  const recharts = await original<typeof import("recharts")>();
  return {
    ...recharts,
    ResponsiveContainer: ({ children, height }: { children: ReactNode; height: number }) =>
      isValidElement(children)
        ? cloneElement(children as React.ReactElement<{ width: number; height: number }>, {
            width: 600,
            height,
          })
        : null,
  };
});

// Reduced motion: lines draw whole at once, with their own dashes, rather than animating in.
beforeAll(() => {
  window.matchMedia = ((query: string) => ({
    matches: true,
    media: query,
    addEventListener() {},
    removeEventListener() {},
  })) as unknown as typeof window.matchMedia;
});
afterEach(cleanup);

const months = ["2026-01-01", "2026-02-01", "2026-03-01", "2026-04-01"];
const usd = { kind: "currency", currency: "USD" } as const;
const pct = { kind: "percent", decimals: 1, signed: true } as const;
/** Revenue by month with its previous month, % change and the same month a year before. */
const compared = months.map((period, index) => ({
  period,
  revenue: 1000 + index * 200,
  revenue_previous: 800 + index * 200,
  revenue_change_pct: 200 / (800 + index * 200),
  revenue_last_year: 700 + index * 150,
}));
const comparedSpec: ChartSpec = {
  type: "line",
  x: "period",
  y: ["revenue", "revenue_previous", "revenue_change_pct"],
  previous: { revenue_previous: { of: "revenue", period: "previous month" } },
  labels: {
    revenue: "Revenue",
    revenue_previous: "Revenue (previous month)",
    revenue_change_pct: "Revenue % change",
  },
  formats: { revenue: usd, revenue_previous: usd, revenue_change_pct: pct },
};
/** Events and active users by week: counts far apart, and a share as a %. */
const usage = months.map((period, index) => ({
  period,
  events: 50_000 + index * 4_000,
  users: 900 + index * 30,
  activation: 0.3 + index * 0.02,
}));

/** What a cartesian chart drew: each line's name, colour and dashes, the axes and the legend. */
function drawnChart(spec: ChartSpec, rows: readonly Record<string, unknown>[]) {
  const { container } = render(<AnswerChart spec={spec} rows={rows} title="Revenue" />);
  const figures = [...container.querySelectorAll("[data-slot=answer-chart]")];
  return {
    figures: figures.length,
    charts: figures.map((figure) => ({
      lines: [...figure.querySelectorAll("path.recharts-line-curve")].map((path) => ({
        name: path.getAttribute("name"),
        stroke: path.getAttribute("stroke"),
        dash: path.getAttribute("stroke-dasharray"),
      })),
      bars: figure.querySelectorAll(".recharts-bar").length,
      valueAxes: figure.querySelectorAll(".recharts-yAxis").length,
      rightTicks: [...figure.querySelectorAll('text[orientation="right"]')].map(
        (tick) => tick.textContent,
      ),
      references: [...figure.querySelectorAll(".recharts-reference-line line")].map((line) =>
        line.getAttribute("stroke-dasharray"),
      ),
      // Recharts draws a reference line's label in a layer of its own.
      referenceLabels: [...figure.querySelectorAll("text.fill-muted-foreground")].map(
        (label) => label.textContent,
      ),
      legend: [...figure.querySelectorAll("[data-slot=chart-legend] li")].map((item) => ({
        name: item.textContent,
        dashed: item.querySelector("[data-slot=legend-dash]") !== null,
      })),
    })),
  };
}

describe("overlay (AN-V1)", () => {
  it("draws several measures on one chart, a % on a second axis", () => {
    const spec: ChartSpec = {
      type: "line",
      x: "period",
      y: ["events", "activation"],
      layout: "overlay",
      formats: { activation: { kind: "percent" } },
    };
    expect(drawsSeparately(spec, usage)).toBe(false);
    expect(rightAxisOf(spec, usage)).toEqual(["activation"]);
    const drawn = drawnChart(spec, usage);
    expect(drawn.figures).toBe(1);
    expect(drawn.charts[0]!.valueAxes).toBe(2);
    expect(drawn.charts[0]!.rightTicks.length).toBeGreaterThan(1);
    expect(drawn.charts[0]!.rightTicks.every((tick) => tick?.endsWith("%"))).toBe(true);
    expect(drawn).toMatchSnapshot();
  });

  it("moves a count far from the first measure's scale to the right axis", () => {
    const spec: ChartSpec = {
      type: "line",
      x: "period",
      y: ["events", "users"],
      layout: "overlay",
    };
    expect(rightAxisOf(spec, usage)).toEqual(["users"]);
    expect(rightAxisOf({ ...spec, y: ["events", "events"], layout: "overlay" }, usage)).toEqual([]);
  });

  it("keeps small multiples as an explicit layout, and as the fallback for clashing scales", () => {
    const spec: ChartSpec = { type: "line", x: "period", y: ["events", "users"] };
    expect(drawsSeparately(spec, usage)).toBe(true);
    expect(drawsSeparately({ ...spec, layout: "overlay" }, usage)).toBe(false);
    expect(
      drawsSeparately({ ...spec, y: ["users", "users"], layout: "small-multiples" }, usage),
    ).toBe(true);
    const drawn = drawnChart({ ...spec, layout: "small-multiples" }, usage);
    expect(drawn.figures).toBe(2);
    expect(drawn.charts.map((chart) => chart.lines.map((line) => line.name))).toEqual([
      ["events"],
      ["users"],
    ]);
  });
});

describe("the previous period (AN-V1)", () => {
  it("draws dashed beside its measure, in its colour, on one chart with the % change on the right", () => {
    // Different units would have drawn apart; an earlier period overlays by default.
    expect(drawsSeparately(comparedSpec, compared)).toBe(false);
    expect(rightAxisOf(comparedSpec, compared)).toEqual(["revenue_change_pct"]);
    const drawn = drawnChart(comparedSpec, compared);
    expect(drawn.figures).toBe(1);
    const [revenue, previous, change] = drawn.charts[0]!.lines;
    expect(previous!.stroke).toBe(revenue!.stroke);
    expect(previous!.dash).toBe("6 4");
    expect(revenue!.dash).toBeNull();
    expect(change!.stroke).not.toBe(revenue!.stroke);
    expect(drawn.charts[0]!.legend).toContainEqual({
      name: "Revenue (previous month)",
      dashed: true,
    });
    expect(drawn).toMatchSnapshot();
  });

  it("gives each earlier period its own dashes, and pairs them with their split's colour", () => {
    const spec: ChartSpec = {
      ...comparedSpec,
      y: ["revenue", "revenue_previous", "revenue_last_year"],
      previous: {
        revenue_previous: { of: "revenue", period: "previous month" },
        revenue_last_year: { of: "revenue", period: "previous year" },
      },
    };
    const { marks } = cartesianLayout(spec, compared, "month");
    expect(marks.map((mark) => [mark.series.measure, mark.color, mark.dash])).toEqual([
      ["revenue", "var(--chart-1)", undefined],
      ["revenue_previous", "var(--chart-1)", "6 4"],
      ["revenue_last_year", "var(--chart-1)", "2 3"],
    ]);
    const split = ["EU", "US"].flatMap((region, offset) =>
      compared.map((row) => ({
        ...row,
        region,
        revenue: row.revenue + offset,
        revenue_previous: row.revenue_previous + offset,
      })),
    );
    const byRegion = cartesianLayout(
      { ...comparedSpec, y: ["revenue", "revenue_previous"], series: "region" },
      split,
      "month",
    ).marks;
    const colorOf = (name: string) => byRegion.find((mark) => mark.series.name === name)!.color;
    expect(colorOf("EU (previous month)")).toBe(colorOf("EU"));
    expect(colorOf("US (previous month)")).toBe(colorOf("US"));
    expect(colorOf("US")).not.toBe(colorOf("EU"));
  });

  it("is a line on a bar chart, with no running tail of its own", () => {
    const spec: ChartSpec = { ...comparedSpec, type: "bar", y: ["revenue", "revenue_previous"] };
    const layout = cartesianLayout(spec, compared, "month");
    expect(layout.marks.map((mark) => mark.kind)).toEqual(["bar", "line"]);
    const drawn = drawnChart(spec, compared);
    expect(drawn.charts[0]!.bars).toBe(1);
    expect(drawn.charts[0]!.lines).toEqual([
      { name: "Revenue (previous month)", stroke: "var(--chart-1)", dash: "6 4" },
    ]);
  });
});

describe("the previous period of a split chart (B7)", () => {
  const byCurrency = ["USD", "EUR", "INR"].flatMap((currency, offset) =>
    compared.map((row) => ({
      period: row.period,
      currency,
      revenue: row.revenue + offset * 100,
      revenue_previous: row.revenue_previous + offset * 100,
    })),
  );
  const spec: ChartSpec = {
    type: "line",
    x: "period",
    series: "currency",
    y: ["revenue", "revenue_previous"],
    previous: { revenue_previous: { of: "revenue", period: "previous year" } },
    labels: { revenue: "Invoiced revenue", revenue_previous: "Invoiced revenue (previous year)" },
  };

  it("names each split once, its earlier period by the period alone", () => {
    const names = cartesianLayout(spec, byCurrency, "month").marks.map((mark) => mark.series.name);
    expect(names).toEqual([
      "INR",
      "EUR",
      "USD",
      "INR (previous year)",
      "EUR (previous year)",
      "USD (previous year)",
    ]);
  });

  it("gives the legend one entry per split and one dashed note for the earlier period", () => {
    expect(drawnChart(spec, byCurrency).charts[0]!.legend).toEqual([
      { name: "INR", dashed: false },
      { name: "EUR", dashed: false },
      { name: "USD", dashed: false },
      { name: "previous year", dashed: true },
    ]);
  });
});

describe("the previous period of a single point", () => {
  it("is a lighter bar with a dashed outline beside its measure's bar, not a dotless line", () => {
    const spec: ChartSpec = { ...comparedSpec, y: ["revenue", "revenue_previous"] };
    const one = compared.slice(-1);
    const layout = cartesianLayout(spec, one, "month");
    expect(layout.marks.map((mark) => [mark.kind, mark.dash ?? null])).toEqual([
      ["bar", null],
      ["bar", "6 4"],
    ]);
    const { container } = render(<AnswerChart spec={spec} rows={one} title="Revenue" />);
    const earlier = container.querySelector('.recharts-bar-rectangle path[stroke-dasharray="6 4"]');
    expect(earlier?.getAttribute("fill-opacity")).toBe("0.3");
  });
});

describe("a number's change (AN-V1)", () => {
  const spec: ChartSpec = {
    type: "kpi",
    y: ["revenue"],
    previous: {
      revenue_previous: { of: "revenue", period: "previous month" },
      revenue_last_year: { of: "revenue", period: "previous year" },
    },
    labels: { revenue: "Revenue" },
    formats: { revenue: usd },
  };

  it("is worked out as Core's percentChange, against each earlier period", () => {
    expect(
      kpiDeltas(
        spec,
        { revenue: 1200, revenue_previous: 1000, revenue_last_year: 1500 },
        "revenue",
      ),
    ).toEqual([
      {
        column: "revenue_previous",
        period: "previous month",
        previous: 1000,
        change: 200,
        ratio: 0.2,
      },
      {
        column: "revenue_last_year",
        period: "previous year",
        previous: 1500,
        change: -300,
        ratio: -0.2,
      },
    ]);
    expect(kpiDeltas(spec, { revenue: 5, revenue_previous: 0 }, "revenue")[0]).toMatchObject({
      change: 5,
      ratio: null,
    });
  });

  it("shows the latest period's value, ▲ or ▼ with the %, and what it is against", () => {
    const rows = compared.map((row) => ({ ...row, revenue_previous: row.revenue_previous }));
    const { container } = render(
      <AnswerChart
        spec={{ ...spec, previous: { revenue_previous: spec.previous!.revenue_previous! } }}
        rows={[...rows].reverse()}
        title="Revenue"
        grain="month"
      />,
    );
    const kpis = container.querySelector("[data-slot=answer-kpis]")!;
    // April's revenue, not the first row's.
    expect(kpis.textContent).toContain("$1,600.00");
    const delta = kpis.querySelector("[data-slot=kpi-delta]")!;
    expect(delta.getAttribute("data-direction")).toBe("up");
    expect(delta.textContent).toBe("▲ Up 14.3%vs previous month");
    expect(delta.querySelector(".text-success")).not.toBeNull();
    expect(kpis.querySelector("[data-slot=kpi-period]")!.textContent).toBe("Apr 2026");
    expect(kpis.innerHTML).toMatchSnapshot();
  });

  it("falls in red, and reads short in a tile", () => {
    const { container } = render(
      <AnswerChart
        spec={spec}
        rows={[{ revenue: 900_000, revenue_previous: 1_000_000, revenue_last_year: 300_000 }]}
        title="Revenue"
        compact
      />,
    );
    const deltas = [...container.querySelectorAll("[data-slot=kpi-delta]")];
    expect(deltas.map((delta) => delta.getAttribute("data-direction"))).toEqual(["down", "up"]);
    expect(deltas[0]!.querySelector(".text-destructive")!.textContent).toBe("▼ Down 10.0%");
    expect(deltas[1]!.textContent).toContain("200.0%");
    expect(container.querySelector("[data-slot=answer-kpis]")!.innerHTML).toMatchSnapshot();
  });
});

describe("a number over a period still running", () => {
  const spec: ChartSpec = {
    type: "kpi",
    y: ["revenue"],
    previous: { revenue_previous: { of: "revenue", period: "previous month" } },
  };
  // Mid-April: April is still running.
  const now = Date.parse("2026-04-15T12:00:00Z");

  it("compares the last complete period, not part of one against a whole one", () => {
    expect(kpiRow(spec, compared, "month", now)).toEqual({ row: compared[2], partial: false });
    // Without a comparison, the running period, marked as such.
    expect(kpiRow({ type: "kpi", y: ["revenue"] }, compared, "month", now)).toEqual({
      row: compared[3],
      partial: true,
    });
    // With no complete period to show, also the running one, marked.
    expect(kpiRow(spec, compared.slice(-1), "month", now)).toEqual({
      row: compared[3],
      partial: true,
    });
    // Once April is over, April.
    expect(kpiRow(spec, compared, "month", Date.parse("2026-05-02T00:00:00Z")).row).toBe(
      compared[3],
    );
  });

  it("changes a percent by percentage points", () => {
    const { container } = render(
      <AnswerChart
        spec={{
          type: "kpi",
          y: ["rate"],
          previous: { rate_previous: { of: "rate", period: "previous month" } },
          formats: { rate: { kind: "percent" } },
        }}
        rows={[{ rate: 0.42, rate_previous: 0.4 }]}
        title="Rate"
      />,
    );
    expect(container.querySelector("[data-slot=kpi-delta]")!.textContent).toBe(
      "▲ Up 2.0 ppvs previous month",
    );
  });
});

describe("reference lines (AN-V2)", () => {
  it("take a constant, or a column's average, least, most or median", () => {
    const rows = [{ v: 1 }, { v: 3 }, { v: 8 }, { v: null }];
    expect(referenceValue({ value: 5 }, rows)).toBe(5);
    expect(referenceValue({ field: "v", aggregate: "avg" }, rows)).toBe(4);
    expect(referenceValue({ field: "v", aggregate: "min" }, rows)).toBe(1);
    expect(referenceValue({ field: "v", aggregate: "max" }, rows)).toBe(8);
    expect(referenceValue({ field: "v", aggregate: "median" }, rows)).toBe(3);
    expect(referenceValue({ field: "v", aggregate: "median" }, rows.slice(0, 2))).toBe(2);
    expect(referenceValue({ field: "w", aggregate: "avg" }, rows)).toBeNull();
  });

  it("draw dashed across a line chart, with the value axis reaching a target above the data", () => {
    const spec: ChartSpec = {
      type: "line",
      x: "period",
      y: ["revenue"],
      labels: { revenue: "Revenue" },
      formats: { revenue: usd },
      referenceLines: [
        { value: 3000, label: "Target" },
        { field: "revenue", aggregate: "avg" },
      ],
    };
    const layout = cartesianLayout(spec, compared, "month");
    expect(layout.references).toEqual([
      { value: 3000, label: "Target $3K", axis: "left" },
      { value: 1300, label: "Average Revenue $1.3K", axis: "left" },
    ]);
    expect(layout.left.domain[1]).toBeGreaterThanOrEqual(3000);
    const drawn = drawnChart(spec, compared);
    expect(drawn.charts[0]!.references).toEqual(["3 3", "3 3"]);
    expect(drawn.charts[0]!.referenceLabels).toEqual(["Target $3K", "Average Revenue $1.3K"]);
    expect(drawn).toMatchSnapshot();
  });

  it("draw on bar charts, upright and across, and on the axis of the column they read", () => {
    const regions = ["EU", "US", "APAC"].map((region, index) => ({
      region,
      revenue: 100 + index * 50,
    }));
    const bar: ChartSpec = {
      type: "bar",
      x: "region",
      y: ["revenue"],
      referenceLines: [{ field: "revenue", aggregate: "max", label: "Best" }],
    };
    const upright = drawnChart(bar, regions).charts[0]!;
    expect(upright.references).toEqual(["3 3"]);
    expect(upright.referenceLabels).toEqual(["Best 200"]);
    cleanup();
    expect(
      drawnChart({ ...bar, orientation: "horizontal" }, regions).charts[0]!.references,
    ).toHaveLength(1);
    const onRight = cartesianLayout(
      { ...comparedSpec, referenceLines: [{ field: "revenue_change_pct", aggregate: "avg" }] },
      compared,
      "month",
    ).references;
    expect(onRight[0]!.axis).toBe("right");
  });
});

describe("table colour rules (AN-V2)", () => {
  it("paint a change's sign, thresholds and a scale; a cell with no value never", () => {
    expect(cellPaint({ kind: "delta" }, 0.2, null)).toEqual({ tone: "positive" });
    expect(cellPaint({ kind: "delta" }, "-3", null)).toEqual({ tone: "negative" });
    expect(cellPaint({ kind: "delta", invert: true }, 0.2, null)).toEqual({ tone: "negative" });
    expect(cellPaint({ kind: "delta" }, 0, null)).toBeNull();
    const threshold: ColumnRule = {
      kind: "threshold",
      rules: [
        { operator: "gte", value: 100, tone: "positive" },
        { operator: "lt", value: 10, tone: "negative" },
      ],
    };
    expect(cellPaint(threshold, 150, null)).toEqual({ tone: "positive", fill: true });
    expect(cellPaint(threshold, 5, null)).toEqual({ tone: "negative", fill: true });
    expect(cellPaint(threshold, 50, null)).toBeNull();
    const range = columnRange([{ v: 10 }, { v: 30 }, { v: null }], "v");
    expect(range).toEqual({ low: 10, high: 30 });
    expect(cellPaint({ kind: "scale" }, 20, range)).toEqual({ shade: 0.5 });
    expect(cellPaint({ kind: "scale", reverse: true }, 30, range)).toEqual({ shade: 0 });
    expect(cellPaint({ kind: "scale" }, null, range)).toBeNull();
  });

  it("colour a table's calculation columns: green and red for a change, shades for a scale", () => {
    const rows = [
      { region: "EU", revenue: 1200, revenue_change_pct: 0.2, orders: 30 },
      { region: "US", revenue: 800, revenue_change_pct: -0.1, orders: 4 },
      { region: "APAC", revenue: 1000, revenue_change_pct: null, orders: 12 },
    ];
    const { container } = render(
      <AnswerChart
        spec={{
          type: "table",
          formats: { revenue: usd, revenue_change_pct: pct },
          table: {
            conditional: {
              revenue: { kind: "scale" },
              revenue_change_pct: { kind: "delta" },
              orders: {
                kind: "threshold",
                rules: [{ operator: "lt", value: 10, tone: "warning" }],
              },
            },
          },
        }}
        rows={rows}
        title="Revenue by region"
      />,
    );
    const cells = (column: number) =>
      [...container.querySelectorAll("tbody tr")].map((row) => row.children[column]!);
    expect(cells(2).map((cell) => [cell.textContent, cell.getAttribute("data-tone")])).toEqual([
      ["+20.0%", "positive"],
      ["-10.0%", "negative"],
      ["–", null],
    ]);
    expect(cells(2)[0]!.className).toContain("text-success");
    expect(cells(2)[1]!.className).toContain("text-destructive");
    expect(cells(1).map((cell) => (cell as HTMLElement).style.background)).toEqual([
      "color-mix(in srgb, var(--chart-1) 32%, transparent)",
      "color-mix(in srgb, var(--chart-1) 4%, transparent)",
      "color-mix(in srgb, var(--chart-1) 18%, transparent)",
    ]);
    expect(cells(3)[1]!.className).toContain("bg-draft-soft");
    expect(cells(0)[0]!.getAttribute("data-tone")).toBeNull();
    expect(container.querySelector("tbody")!.innerHTML).toMatchSnapshot();
  });
});

describe("the dashboard's comparison (AN-V2)", () => {
  it("draws a saved trend tile beside its previous year, dashed, without changing the tile", () => {
    const saved = {
      query: { measures: ["revenue"], by: "month" as const },
      chart: { type: "line" as const, x: "period", y: ["revenue"], labels: { revenue: "Revenue" } },
    };
    const query = comparedQuery(saved.query, "previous-year")!;
    const chart = comparedChart(saved.chart, query, "previous-year");
    expect(saved.query).not.toHaveProperty("calculations");
    const rows = compared.map(({ period, revenue, revenue_last_year }) => ({
      period,
      revenue,
      revenue_previous: revenue_last_year,
      revenue_change: revenue - revenue_last_year,
      revenue_change_pct: (revenue - revenue_last_year) / revenue_last_year,
    }));
    const drawn = drawnChart(chart, rows);
    expect(drawn.charts[0]!.lines.map((line) => [line.name, line.dash])).toEqual([
      ["Revenue", null],
      ["Revenue (previous year)", "6 4"],
    ]);
    expect(drawn).toMatchSnapshot();
  });
});

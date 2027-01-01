// @vitest-environment jsdom
import { cloneElement, isValidElement, type ReactNode } from "react";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import type { ChartSpec } from "../../protocol";
import { AnswerChart } from "./answer-chart";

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

afterEach(cleanup);

const months = ["2026-01-01", "2026-02-01", "2026-03-01", "2026-04-01", "2026-05-01"];
const overTime = months.map((period, index) => ({
  period,
  revenue: 100 + index * 37,
  orders: 2 + index,
}));
const regions = ["EU", "US", "APAC", "LATAM"].map((region, index) => ({
  region,
  revenue: 40 + index * 25,
}));

function drawn(spec: ChartSpec, rows: readonly Record<string, unknown>[]) {
  const { container } = render(<AnswerChart spec={spec} rows={rows} title="Revenue" />);
  const lines = (direction: "horizontal" | "vertical") =>
    [...container.querySelectorAll(`.recharts-cartesian-grid-${direction} line`)].map((line) => ({
      x: line.getAttribute("x1"),
      y: line.getAttribute("y1"),
      dash: line.getAttribute("stroke-dasharray"),
    }));
  const ticks = (axis: "yAxis" | "xAxis") =>
    container.querySelectorAll(`.recharts-${axis} .recharts-cartesian-axis-tick`).length;
  return { horizontal: lines("horizontal"), vertical: lines("vertical"), ticks };
}

describe("chart gridlines", () => {
  it.each<ChartSpec["type"]>(["line", "area", "bar"])(
    "run across a %s chart at every value tick by default",
    (type) => {
      const { horizontal, vertical, ticks } = drawn(
        { type, x: "period", y: ["revenue"] },
        overTime,
      );
      expect(horizontal.length).toBeGreaterThan(2);
      expect(horizontal.length).toBe(ticks("yAxis"));
      expect(new Set(horizontal.map((line) => line.y)).size).toBe(horizontal.length);
      expect(vertical).toHaveLength(0);
    },
  );

  it("follow the left axis on a combo chart with a right one", () => {
    const { horizontal, ticks } = drawn(
      { type: "combo", x: "period", y: ["revenue", "orders"], rightAxis: ["orders"] },
      overTime,
    );
    expect(horizontal.length).toBeGreaterThan(2);
    expect(horizontal.length).toBe(
      drawn({ type: "bar", x: "period", y: ["revenue"] }, overTime).horizontal.length,
    );
    expect(ticks("yAxis")).toBeGreaterThan(horizontal.length);
  });

  it("run down a horizontal bar chart at every value tick", () => {
    const { horizontal, vertical, ticks } = drawn(
      { type: "bar", x: "region", y: ["revenue"], orientation: "horizontal" },
      regions,
    );
    expect(vertical.length).toBeGreaterThan(2);
    expect(vertical.length).toBe(ticks("xAxis"));
    expect(horizontal).toHaveLength(0);
  });

  it("draw both ways, dashed, when asked, and none when turned off", () => {
    const both = drawn(
      {
        type: "line",
        x: "period",
        y: ["revenue"],
        display: { grid: "both", gridStyle: "dashed" },
      },
      overTime,
    );
    expect(both.horizontal.length).toBeGreaterThan(2);
    expect(both.vertical.length).toBeGreaterThan(2);
    expect(both.horizontal.every((line) => line.dash === "5 4")).toBe(true);
    cleanup();
    const across = drawn(
      {
        type: "bar",
        x: "region",
        y: ["revenue"],
        orientation: "horizontal",
        display: { grid: "both" },
      },
      regions,
    );
    expect(across.horizontal.length).toBe(regions.length);
    expect(across.vertical.length).toBeGreaterThan(2);
    cleanup();
    const none = drawn(
      { type: "bar", x: "period", y: ["revenue"], display: { grid: "none" } },
      overTime,
    );
    expect(none.horizontal).toHaveLength(0);
    expect(none.vertical).toHaveLength(0);
  });
});

describe("a smooth line (B8)", () => {
  it("never runs past its neighbouring points: each segment's curve stays between its ends", () => {
    // A dip between two highs, and a spike: a spline would overshoot both.
    const values = [120, 118, 40, 125, 124, 300, 130];
    const rows = values.map((revenue, index) => ({
      period: `2026-${String(index + 1).padStart(2, "0")}-01`,
      revenue,
    }));
    const { container } = render(
      <AnswerChart
        spec={{ type: "line", x: "period", y: ["revenue"] }}
        rows={rows}
        title="Revenue"
      />,
    );
    const d = container.querySelector("path.recharts-line-curve")?.getAttribute("d") ?? "";
    // M x,y then one C c1x,c1y,c2x,c2y,x,y per segment: the curve stays within its
    // control points' hull, so each segment's controls must lie between its ends.
    const numbers = [...d.matchAll(/-?\d+(?:\.\d+)?(?:e-?\d+)?/g)].map((match) => Number(match[0]));
    expect(d).toMatch(/^M[^C]*(C[^C]*){6}$/);
    let start = numbers[1]!;
    for (let at = 2; at + 5 < numbers.length + 1; at += 6) {
      const [, c1, , c2, , end] = numbers.slice(at, at + 6) as number[];
      const low = Math.min(start, end!) - 0.01;
      const high = Math.max(start, end!) + 0.01;
      expect(c1).toBeGreaterThanOrEqual(low);
      expect(c1).toBeLessThanOrEqual(high);
      expect(c2).toBeGreaterThanOrEqual(low);
      expect(c2).toBeLessThanOrEqual(high);
      start = end!;
    }
  });
});

describe("a chart of many periods", () => {
  const days = Array.from({ length: 214 }, (_, index) => ({
    period: new Date(Date.UTC(2026, 5, 1 + index)).toISOString().slice(0, 10),
    revenue: 100 + (index % 9) * 10,
  }));
  // Measured as wide as the chart is drawn here.
  beforeAll(() =>
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(private readonly callback: ResizeObserverCallback) {}
        observe() {
          this.callback(
            [{ contentRect: { width: 600 } } as ResizeObserverEntry],
            this as unknown as ResizeObserver,
          );
        }
        disconnect() {}
      },
    ),
  );
  afterAll(() => vi.unstubAllGlobals());

  it("draws every one in the width it has, naming only as many as fit", () => {
    const { container } = render(
      <AnswerChart
        spec={{ type: "bar", x: "period", y: ["revenue"], display: { dataLabels: true } }}
        rows={days}
        grain="day"
        title="Revenue"
      />,
    );
    const bars = [...container.querySelectorAll(".recharts-bar-rectangle")];
    expect(bars).toHaveLength(days.length);
    expect(container.querySelector("svg")?.getAttribute("width")).toBe("600");
    const names = container.querySelectorAll(".recharts-xAxis .recharts-cartesian-axis-tick");
    expect(names.length).toBeGreaterThan(2);
    // Text measures as no width here, so only the gap between names thins them.
    expect(names.length).toBeLessThan(days.length / 4);
  });

  it("writes values on as many points as have room, the latest among them", () => {
    // Without motion: values come once the marks have finished drawing in.
    vi.stubGlobal("matchMedia", () => ({
      matches: true,
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
    const written = (rows: typeof days, type: "bar" | "line") => {
      const { container } = render(
        <AnswerChart
          spec={{ type, x: "period", y: ["revenue"], display: { dataLabels: true } }}
          rows={rows}
          grain="day"
          title="Revenue"
        />,
      );
      return [...container.querySelectorAll(".recharts-label-list text")]
        .map((text) => text.textContent)
        .filter(Boolean);
    };
    expect(written(days.slice(0, 5), "bar")).toHaveLength(5);
    for (const type of ["bar", "line"] as const) {
      const values = written(days, type);
      expect(values.length).toBeGreaterThan(5);
      expect(values.length).toBeLessThan(40);
      expect(values.at(-1)).toBe(String(days.at(-1)!.revenue));
    }
  });

  it("names every category, slanted when the names don't fit side by side", () => {
    const named = (count: number) => {
      const rows = Array.from({ length: count }, (_, index) => ({
        region: `a_long_region_name_${index}`,
        revenue: 10 + index,
      }));
      const { container } = render(
        <AnswerChart
          spec={{ type: "bar", x: "region", y: ["revenue"], orientation: "vertical" }}
          rows={rows}
          title="Revenue"
        />,
      );
      const names = [...container.querySelectorAll(".recharts-xAxis-tick-labels text")];
      return { shown: names.length, slanted: names.some((n) => n.getAttribute("transform")) };
    };
    expect(named(2)).toEqual({ shown: 2, slanted: false });
    expect(named(12)).toEqual({ shown: 12, slanted: true });
  });

  it("keeps drawing when a zoom leaves fewer periods than were dragged across", async () => {
    const onZoom = vi.fn();
    const chart = (rows: typeof days) => (
      <AnswerChart
        spec={{ type: "bar", x: "period", y: ["revenue"] }}
        rows={rows}
        grain="day"
        title="Revenue"
        onZoom={onZoom}
      />
    );
    const { container, rerender } = render(chart(days));
    const surface = container.querySelector<HTMLElement>(".recharts-wrapper")!;
    // A crosshair says it can be dragged across.
    expect(surface.style.cursor).toBe("crosshair");
    // Recharts reports a move a frame late, so the last can land after the button is let go.
    const frame = () => act(() => new Promise((done) => setTimeout(done, 40)));
    fireEvent.mouseDown(surface, { clientX: 300, clientY: 100 });
    await frame();
    fireEvent.mouseMove(surface, { clientX: 400, clientY: 100 });
    await frame();
    fireEvent.mouseMove(surface, { clientX: 420, clientY: 100 });
    fireEvent.mouseUp(surface, { clientX: 420, clientY: 100 });
    await frame();
    expect(onZoom).toHaveBeenCalledTimes(1);
    const [from, to] = onZoom.mock.calls[0]! as [string, string];
    expect(from < to).toBe(true);
    rerender(chart(days.filter((day) => day.period >= from && day.period <= to)));
    expect(container.querySelector(".recharts-reference-area")).toBeNull();
    expect(container.querySelectorAll(".recharts-bar-rectangle").length).toBeGreaterThan(2);
  });

  it("draws a few as before", () => {
    const { container } = render(
      <AnswerChart
        spec={{ type: "bar", x: "period", y: ["revenue"] }}
        rows={overTime}
        title="Revenue"
      />,
    );
    expect(container.querySelectorAll(".recharts-bar-rectangle")).toHaveLength(overTime.length);
  });
});

describe("a table's skeleton", () => {
  it("takes the loaded table's size: a page of rows, its columns and the pager", async () => {
    const { ChartSkeleton } = await import("./skeleton");
    const { container } = render(<ChartSkeleton type="table" table={{ rows: 10, columns: 3 }} />);
    const rows = container.querySelectorAll('[data-slot="table-skeleton-row"]');
    expect(rows).toHaveLength(10);
    expect(rows[0]!.children).toHaveLength(3);
    // Each cell one text line high, as a loaded row is.
    expect(rows[0]!.querySelector(".h-\\[1lh\\]")).toBeTruthy();
    expect(container.querySelector(".h-6")).toBeTruthy();
  });
});

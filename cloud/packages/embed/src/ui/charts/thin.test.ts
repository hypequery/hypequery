import { describe, expect, it } from "vitest";
import { cartesianLayout } from "./cartesian-layout";
import { thinPoints } from "./thin";

type P = { at: number; a: number | null; b: number | null };
const many = (count: number, value: (at: number) => Omit<P, "at">): P[] =>
  Array.from({ length: count }, (_, at) => ({ at, ...value(at) }));
const read = [(point: P) => point.a, (point: P) => point.b];

describe("thinPoints", () => {
  it("leaves a chart within its limit alone", () => {
    const points = many(500, (at) => ({ a: at, b: at }));
    expect(thinPoints(points, 500, read)).toBe(points);
  });

  it("keeps the ends, every series' spikes and gaps, in order", () => {
    const points = many(10_000, (at) => ({
      a: at === 4_321 ? 9_999 : at % 7,
      b: at === 7_654 ? -50 : at % 5,
    }));
    points[6_000] = { at: 6_000, a: null, b: null };
    const thin = thinPoints(points, 400, read);
    const kept = thin.map((point) => point.at);
    expect(thin.length).toBeLessThanOrEqual(400);
    expect(thin.length).toBeGreaterThan(380);
    expect(kept).toEqual(expect.arrayContaining([0, 4_321, 6_000, 7_654, 9_998, 9_999]));
    expect(kept).toEqual([...new Set(kept)].sort((x, y) => x - y));
  });

  it("spreads what it keeps evenly, so time isn't squeezed", () => {
    const kept = thinPoints(
      many(10_000, (at) => ({ a: Math.sin(at), b: at })),
      400,
      read,
    ).map((point) => point.at);
    // Halfway along the chart is halfway through the range.
    expect(Math.abs(kept[Math.floor(kept.length / 2)]! - 5_000)).toBeLessThan(200);
  });
});

describe("a chart with a row a day for decades", () => {
  const rows = Array.from({ length: 10_000 }, (_, at) => ({
    period: new Date(Date.UTC(1999, 0, 1 + at)).toISOString().slice(0, 10),
    total: at === 5_000 ? 1_000_000 : at,
  }));

  it.each([
    ["line", 500],
    ["bar", 400],
  ] as const)("draws a %s within its budget and keeps the peak", (type, budget) => {
    const layout = cartesianLayout({ type, x: "period", y: ["total"] }, rows, "day");
    expect(layout.points.length).toBeLessThanOrEqual(budget);
    expect(layout.points.some((point) => point.s0 === 1_000_000)).toBe(true);
    expect(layout.points[0]!.x).toBe("1999-01-01");
    // What the chart says it shows is still all of it.
    expect(layout.data.points).toHaveLength(10_000);
  });

  it("keeps the peak of a stack, which no one series has", () => {
    const stacked = rows.map(({ period }, at) => ({
      period,
      a: at === 5_001 ? 60 : at % 2 ? 0 : 100,
      b: at === 5_001 ? 60 : at % 2 ? 100 : 0,
    }));
    const layout = cartesianLayout(
      { type: "stacked-bar", x: "period", y: ["a", "b"] },
      stacked,
      "day",
    );
    expect(layout.points.some((point) => point.x === stacked[5_001]!.period)).toBe(true);
  });
});

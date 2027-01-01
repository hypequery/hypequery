import { formatLabel, formatPeriod, formatValue, isDateColumn, type TimeGrain } from "../../format";
import { budgetOf } from "../../charts/kinds";
import { nextPeriod, OTHER, periodTime } from "../../charts/results";
import type { ChartSpec, Row, ValueFormat } from "../../protocol";

/**
 * Answer rows shaped for a chart: points, series, categories and time. Pure,
 * so the rules are tested apart from drawing. Every number comes from rows.
 */

/** Series drawn by name when a chart's kind sets none; the rest are summed as "Other". */
export const MAX_SERIES = 6;
/** Bars drawn for categories when a chart's kind sets none. */
export const MAX_CATEGORIES = 15;
/** Time periods filled in; past this a gap is just a gap. */
const MAX_FILLED = 2_000;

export type Series = {
  readonly key: string;
  readonly name: string;
  readonly measure: string;
  /** The split's value it draws (or "Other"), when the chart is split by a field. */
  readonly split?: string;
};
export type Point = Record<string, string | number | null> & { readonly x: string };

/** A value as a number, or null when there is none (a gap, not a zero). */
export function numeric(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const parsed = typeof value === "number" ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

/** Whether a chart's axis is time: periods in order, rather than categories. */
export const runsOverTime = (spec: ChartSpec, rows: readonly Row[]) =>
  spec.x === undefined || spec.x === "period" || isDateColumn(rows, spec.x);

export const labelOf = (spec: ChartSpec, field: string) => spec.labels?.[field] ?? field;

/**
 * How a value column's numbers read: its own format, or for an earlier value its
 * measure's. The chart's `format` is its first measure's, so where columns have
 * formats of their own, one without (a count beside revenue) is a plain number.
 */
export function formatOf(spec: ChartSpec, column: string): ValueFormat | undefined {
  const own = spec.formats?.[column] ?? spec.formats?.[spec.previous?.[column]?.of ?? ""];
  if (own) return own;
  const perColumn = Object.keys(spec.formats ?? {}).length > 0;
  return perColumn && column !== spec.y?.[0] ? undefined : spec.format;
}

/**
 * Percent measures stored as 0–100 rather than 0–1 would read as 8,500%:
 * when every value is over 1.5, they are read as whole percents. A computed
 * ratio (`fraction`: a % change, a share) is 0–1 by construction, so +240%
 * stays +240%.
 */
export function percentScale(rows: readonly Row[], measure: string, format?: ValueFormat) {
  if (format?.kind !== "percent" || format.fraction) return 1;
  const values = rows.map((row) => numeric(row[measure])).filter((value) => value !== null);
  return values.length && values.every((value) => Math.abs(value) > 1.5) ? 0.01 : 1;
}

/**
 * Round axis ticks: about four, at steps of 1, 2, 2.5 or 5 times a power of
 * ten (whole steps for counts), from zero (or the lowest negative value) to
 * just past the highest.
 */
export function niceTicks(min: number, max: number, count = 4, whole = false): number[] {
  const low = Math.min(0, min);
  const high = Math.max(0, max);
  if (high === low) return [0, 1];
  const raw = (high - low) / count;
  const power = 10 ** Math.floor(Math.log10(raw));
  // Counts step by whole numbers: 0, 1, 2, never 0.25 or 2.5.
  const factors = whole ? [1, 2, 5, 10] : [1, 2, 2.5, 5, 10];
  const nice = (factors.find((factor) => factor * power >= raw) ?? 10) * power;
  const step = whole ? Math.max(1, nice) : nice;
  const ticks: number[] = [];
  for (let tick = Math.floor(low / step) * step; tick < high + step; tick += step) {
    ticks.push(Number(tick.toPrecision(12)));
    if (tick >= high) break;
  }
  return ticks;
}

/** The period string ClickHouse would return for a filled-in gap. */
const periodString = (time: number) => new Date(time).toISOString().slice(0, 19).replace("T", " ");

export type ChartData = {
  readonly series: readonly Series[];
  readonly points: readonly Point[];
  /** Over time: points are periods, left to right. */
  readonly time: boolean;
  /** The last period is still running, e.g. this month. */
  readonly partial: boolean;
  /** Categories left out of the chart (they're in the table). */
  readonly hidden: number;
};

/**
 * Rows as chart points and the series drawn on them: one series per measure,
 * or, with a `series` field and one measure, the largest few of its values
 * by total, with the rest summed into "Other". Over time, points run left to
 * right, missing periods become gaps, and a period still running is marked.
 * Categories are sorted by value and capped.
 */
export function chartData(
  spec: ChartSpec,
  rows: readonly Row[],
  options: { readonly time: boolean; readonly grain?: TimeGrain; readonly now?: number },
): ChartData {
  const x = spec.x ?? "period";
  const measures = spec.y ?? [];
  const scale = new Map(measures.map((m) => [m, percentScale(rows, m, formatOf(spec, m))]));
  const value = (row: Row, measure: string) => {
    const parsed = numeric(row[measure]);
    return parsed === null ? null : parsed * (scale.get(measure) ?? 1);
  };

  let series: Series[];
  let points: Point[];
  if (spec.series) {
    // Split by a field: its largest few values by name, per measure, the rest as "Other".
    const field = spec.series;
    const totals = new Map<string, number>();
    for (const row of rows) {
      const name = String(row[field] ?? "");
      totals.set(name, (totals.get(name) ?? 0) + Math.abs(value(row, measures[0]!) ?? 0));
    }
    // An "Other" the server already built joins this chart's own, last.
    const ranked = [...totals.keys()]
      .filter((name) => name !== OTHER)
      .sort((a, b) => totals.get(b)! - totals.get(a)!);
    const limit = budgetOf(spec.type).series ?? MAX_SERIES;
    const named = ranked.length > limit + 1 ? ranked.slice(0, limit) : ranked;
    const many = measures.length > 1;
    const keyOf = (index: number | null, measureIndex: number) =>
      `${index === null ? "other" : `s${index}`}${many ? `_${measureIndex}` : ""}`;
    const position = new Map(named.map((name, index) => [name, index]));
    // One measure and its earlier periods: each split reads as its name, an
    // earlier one by its period ("USD (previous year)"), not the measure again.
    const earlierOf = (measure: string) => {
      const previous = spec.previous?.[measure];
      return previous && measures.includes(previous.of) ? previous : undefined;
    };
    const oneMeasure = measures.filter((measure) => !earlierOf(measure)).length === 1;
    series = measures.flatMap((measure, measureIndex) => {
      const period = earlierOf(measure)?.period;
      const suffix = !many
        ? ""
        : !oneMeasure
          ? ` · ${labelOf(spec, measure)}`
          : period
            ? ` (${period})`
            : "";
      const own = named.map((name, index) => ({
        key: keyOf(index, measureIndex),
        name: `${name}${suffix}`,
        measure,
        split: name,
      }));
      return named.length < ranked.length || totals.has(OTHER)
        ? [
            ...own,
            { key: keyOf(null, measureIndex), name: `${OTHER}${suffix}`, measure, split: OTHER },
          ]
        : own;
    });
    const byX = new Map<string, Point>();
    for (const row of rows) {
      const at = String(row[x] ?? "");
      const point = byX.get(at) ?? ({ x: at } as Point);
      const index = position.get(String(row[field] ?? "")) ?? null;
      measures.forEach((measure, measureIndex) => {
        const key = keyOf(index, measureIndex);
        const add = value(row, measure);
        if (add !== null) point[key] = (numeric(point[key]) ?? 0) + add;
      });
      byX.set(at, point);
    }
    points = [...byX.values()];
  } else {
    series = measures.map((measure, index) => ({
      key: `s${index}`,
      name: labelOf(spec, measure),
      measure,
    }));
    points = rows.map((row) => {
      const point = { x: String(row[x] ?? "") } as Point;
      measures.forEach((measure, index) => (point[`s${index}`] = value(row, measure)));
      return point;
    });
  }

  let hidden = 0;
  let partial = false;
  if (options.time) {
    points.sort((a, b) => periodTime(a.x) - periodTime(b.x));
    const grain = options.grain;
    if (grain && points.length > 1) {
      // Missing periods are gaps in the line, not a straight join across them.
      const filled: Point[] = [];
      for (const point of points) {
        const previous = filled.at(-1);
        if (previous) {
          let next = nextPeriod(periodTime(previous.x), grain);
          while (next < periodTime(point.x) && filled.length < MAX_FILLED) {
            filled.push({ x: periodString(next) } as Point);
            next = nextPeriod(next, grain);
          }
        }
        filled.push(point);
      }
      points = filled;
    }
    const last = points.at(-1);
    if (grain && last)
      partial = nextPeriod(periodTime(last.x), grain) > (options.now ?? Date.now());
  } else if (series[0]) {
    // Categories: largest first unless the chart orders them otherwise, and only so many.
    const order =
      spec.display?.order ?? (spec.type === "stacked-bar" || spec.series ? null : "value-desc");
    const total = (point: Point) =>
      series.reduce((sum, entry) => sum + (numeric(point[entry.key]) ?? 0), 0);
    if (order === "label")
      points.sort((a, b) => a.x.localeCompare(b.x, undefined, { numeric: true }));
    else if (order === "value-asc") points.sort((a, b) => total(a) - total(b));
    else if (order === "value-desc") points.sort((a, b) => total(b) - total(a));
    // An "Other" the server built stays last, outside the cap.
    const other = points.filter((point) => point.x === OTHER);
    const named = points.filter((point) => point.x !== OTHER);
    const cap = spec.display?.topN ?? budgetOf(spec.type).categories ?? MAX_CATEGORIES;
    hidden = Math.max(0, named.length - cap);
    points = [...named.slice(0, cap), ...other];
  }
  return { series, points, time: options.time, partial, hidden };
}

/** A sentence for assistive technology: what the chart shows and where it peaks. */
export function chartSummary(
  spec: ChartSpec,
  data: ChartData,
  grain: TimeGrain | undefined,
): string {
  const kind =
    { line: "Line chart", area: "Area chart", bar: "Bar chart" }[
      spec.type as "line" | "area" | "bar"
    ] ?? "Chart";
  const label = (value: string) => (data.time ? formatPeriod(value, grain) : formatLabel(value));
  const parts = data.series.slice(0, 3).map((entry) => {
    const values = data.points
      .map((point) => ({ x: point.x, value: numeric(point[entry.key]) }))
      .filter((item): item is { x: string; value: number } => item.value !== null);
    if (!values.length) return `${entry.name}: no values`;
    const high = values.reduce((a, b) => (b.value > a.value ? b : a));
    const low = values.reduce((a, b) => (b.value < a.value ? b : a));
    const format = formatOf(spec, entry.measure);
    return `${entry.name}: highest ${formatValue(high.value, format)} (${label(high.x)}), lowest ${formatValue(low.value, format)} (${label(low.x)})`;
  });
  const span = data.points.length
    ? `${data.points.length} points, ${label(data.points[0]!.x)} to ${label(data.points.at(-1)!.x)}`
    : "no points";
  return `${kind}, ${span}. ${parts.join("; ")}.`;
}

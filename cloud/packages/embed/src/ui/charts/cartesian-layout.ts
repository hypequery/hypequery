import { budgetOf } from "../../charts/kinds";
import { formatAxis, formatLabel, isDateColumn, type TimeGrain } from "../../format";
import type { ChartDisplay, ChartSpec, Row, ValueFormat } from "../../protocol";
import {
  chartData,
  formatOf,
  labelOf,
  niceTicks,
  numeric,
  percentScale,
  type ChartData,
  type Point,
  type Series,
} from "./data";
import { colorOf } from "./frame";
import { thinPoints } from "./thin";

/**
 * What a cartesian chart draws (line, area, bar, stacked bar, combo), worked
 * out apart from drawing it: each series' mark, axis and colour, the
 * stacking, the orientation, the value axes and the running last period.
 * `cartesian.tsx` turns this into Recharts elements and nothing else.
 */

export type MarkKind = "bar" | "line" | "area";
export type StackMode = "none" | "stacked" | "percent";
export type ValueAxis = {
  readonly ticks: readonly number[];
  readonly domain: readonly [number, number];
  readonly format: ValueFormat | undefined;
};

export type Mark = {
  readonly series: Series;
  readonly kind: MarkKind;
  readonly axis: "left" | "right";
  readonly color: string;
  /**
   * An earlier period of another mark's measure: a line, dashed, in that
   * mark's colour; on a one-point chart, a lighter bar with a dashed outline.
   */
  readonly dash?: string;
};

/** A target or a column's average, drawn across the plot. */
export type DrawnReference = {
  readonly value: number;
  readonly label: string;
  readonly axis: "left" | "right";
};

/** A point as drawn: its values, and the dashed tail of a period still running. */
export type DrawnPoint = Record<string, string | number | null> & { readonly x: string };

export type CartesianLayout = {
  readonly data: ChartData;
  /** The field along x; `period` with a time grain. */
  readonly x: string;
  /** Points run over time, left to right. */
  readonly time: boolean;
  readonly marks: readonly Mark[];
  readonly stack: StackMode;
  /** Bars run across, a row per category, for many or long labels. */
  readonly across: boolean;
  readonly points: readonly DrawnPoint[];
  /** The last period, when it is still running: its line is dashed and its bar lighter. */
  readonly partialAt: string | null;
  readonly left: ValueAxis;
  readonly right: ValueAxis | null;
  readonly log: boolean;
  readonly references: readonly DrawnReference[];
};

/** Dashes for earlier periods, in order: a previous period, then a year before, and so on. */
export const PREVIOUS_DASHES = ["6 4", "2 3", "10 4 2 4"] as const;

/** Series key of a running period's dashed tail. */
export const tailKey = (key: string) => `${key}~partial`;

/** On a combo chart, the measures drawn as lines: the spec's, or all but the first. */
export const linesOf = (spec: ChartSpec): readonly string[] =>
  spec.lines ?? (spec.type === "combo" ? (spec.y ?? []).slice(1) : []);

/**
 * What a measure's values count, from its format: a plain number, a currency
 * (which one) or a percent. Decimals, compact and sign are how it reads, not
 * what it counts, and a measure with no format is a plain number.
 */
function unitOf(format: ValueFormat | undefined): string {
  if (!format || format.kind === "number") return "number";
  if (format.kind === "currency") return `currency:${format.currency ?? ""}`;
  return "percent";
}

/** Measures that don't share a scale: different units, or values more than 20× apart. */
function scalesDiffer(spec: ChartSpec, rows: readonly Row[], measures: readonly string[]) {
  const kinds = new Set(measures.map((m) => unitOf(formatOf(spec, m))));
  if (kinds.size > 1) return true;
  const peaks = measures.map((m) =>
    Math.max(0, ...rows.map((row) => Math.abs(numeric(row[m]) ?? 0))),
  );
  const low = Math.min(...peaks);
  return low > 0 && Math.max(...peaks) / low > 20;
}

/** The drawn columns that are an earlier period of another drawn column (`spec.previous`). */
export function previousOf(spec: ChartSpec): ReadonlyMap<string, string> {
  const drawn = new Set(spec.y ?? []);
  return new Map(
    Object.entries(spec.previous ?? {}).flatMap(([column, { of }]) =>
      drawn.has(column) && drawn.has(of) ? [[column, of] as const] : [],
    ),
  );
}

/**
 * The values each small chart draws, when drawn apart: one group per
 * measure, its earlier periods with it.
 */
export function measureGroups(spec: ChartSpec): string[][] {
  const previous = previousOf(spec);
  return (spec.y ?? [])
    .filter((column) => !previous.has(column))
    .map((measure) => [
      measure,
      ...[...previous].flatMap(([column, of]) => (of === measure ? [column] : [])),
    ]);
}

/**
 * Whether to draw one small chart per measure instead (`layout`, AN-V1):
 * always when asked for small multiples, never for an overlay; unset, when
 * measures on different scales would squash each other, with no split, no
 * stacking, no axis the spec chose and no earlier period to draw beside one.
 */
export function drawsSeparately(spec: ChartSpec, rows: readonly Row[]) {
  const groups = measureGroups(spec);
  if (spec.layout === "small-multiples") return groups.length > 1;
  if (spec.layout === "overlay" || previousOf(spec).size) return false;
  const measures = spec.y ?? [];
  if (spec.series || measures.length < 2 || spec.rightAxis || spec.type === "combo") return false;
  if (spec.type === "stacked-bar" || (spec.stack && spec.stack !== "none")) return false;
  return scalesDiffer(spec, rows, measures);
}

/**
 * The measures read on the right axis: the spec's; on a combo its lines when
 * scales differ; on an overlay (asked for, or drawn with earlier periods)
 * each measure on a different scale from the first, a count beside a %.
 * An earlier period always reads on its measure's axis.
 */
export function rightAxisOf(spec: ChartSpec, rows: readonly Row[]): readonly string[] {
  if (spec.rightAxis) return spec.rightAxis;
  const previous = previousOf(spec);
  const withPrevious = (measures: readonly string[]) => [
    ...measures,
    ...[...previous].flatMap(([column, of]) => (measures.includes(of) ? [column] : [])),
  ];
  if (spec.type === "combo") {
    const lines = linesOf(spec).filter((m) => !previous.has(m));
    const bars = (spec.y ?? []).filter((m) => !lines.includes(m) && !previous.has(m));
    if (!bars.length || !lines.length) return [];
    return scalesDiffer(spec, rows, [bars[0]!, lines[0]!]) ? withPrevious(lines) : [];
  }
  const overlay = spec.layout === "overlay" || (spec.layout === undefined && previous.size > 0);
  const stacked = spec.type === "stacked-bar" || (spec.stack && spec.stack !== "none");
  if (!overlay || stacked) return [];
  const [first, ...rest] = (spec.y ?? []).filter((m) => !previous.has(m));
  if (!first) return [];
  return withPrevious(rest.filter((measure) => scalesDiffer(spec, rows, [first, measure])));
}

/** A reference line's value from the rows: a constant, or a column's average, least, most or median. */
export function referenceValue(
  line: NonNullable<ChartSpec["referenceLines"]>[number],
  rows: readonly Row[],
  scale = 1,
): number | null {
  if ("value" in line) return line.value;
  const values = rows
    .map((row) => numeric(row[line.field]))
    .filter((value): value is number => value !== null)
    .map((value) => value * scale)
    .sort((a, b) => a - b);
  if (!values.length) return null;
  if (line.aggregate === "min") return values[0]!;
  if (line.aggregate === "max") return values.at(-1)!;
  if (line.aggregate === "median") {
    const middle = Math.floor(values.length / 2);
    return values.length % 2 ? values[middle]! : (values[middle - 1]! + values[middle]!) / 2;
  }
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

const AGGREGATE_WORDS = {
  avg: "Average",
  min: "Lowest",
  max: "Highest",
  median: "Median",
} as const;

/** Stacking as drawn: a stacked-bar chart stacks unless told not to; lines never do. */
export function stackOf(spec: ChartSpec): StackMode {
  if (spec.type === "stacked-bar")
    return spec.stack === "percent" ? "percent" : spec.stack === "none" ? "none" : "stacked";
  if (spec.type === "line" || spec.type === "combo") return "none";
  return spec.stack ?? "none";
}

/** Value-axis ticks for some series: round steps, or the chart's own bounds. */
function valueAxis(
  points: ChartData["points"],
  series: readonly Series[],
  stacked: boolean,
  axis: ChartDisplay["yAxis"],
  format: ValueFormat | undefined,
  /** Values the axis must reach besides the points', e.g. a target line. */
  also: readonly number[] = [],
): ValueAxis {
  const values = points.flatMap((point) =>
    stacked
      ? [
          series.reduce((sum, entry) => sum + Math.max(0, numeric(point[entry.key]) ?? 0), 0),
          series.reduce((sum, entry) => sum + Math.min(0, numeric(point[entry.key]) ?? 0), 0),
        ]
      : series.map((entry) => numeric(point[entry.key]) ?? 0),
  );
  // A count (every value whole, read as a number) never ticks at 0.25.
  const whole = format?.kind !== "percent" && !format?.decimals && values.every(Number.isInteger);
  values.push(...also);
  const low = axis?.min ?? Math.min(0, ...values);
  // Up to the highest value; a flat chart gets one step, so a % under 100 isn't squashed.
  const peak = Math.max(low, ...values);
  const high = axis?.max ?? (peak > low ? peak : low + 1);
  const ticks = niceTicks(low, high, 4, whole).filter(
    (tick) =>
      (axis?.min === undefined || tick >= axis.min) &&
      (axis?.max === undefined || tick <= axis.max),
  );
  const domain: [number, number] = [axis?.min ?? ticks[0] ?? 0, axis?.max ?? ticks.at(-1) ?? 1];
  return { ticks: ticks.length > 1 ? ticks : domain, domain, format };
}

/**
 * A period still running compared with a whole one reads as a fall (a month
 * three days in, −90%): its change (a signed value, e.g. a % change) is left
 * off the chart. The table keeps it.
 */
function withoutRunningChange(spec: ChartSpec, data: ChartData): ChartData {
  const changes = data.series.filter((entry) => formatOf(spec, entry.measure)?.signed);
  if (!data.partial || !changes.length) return data;
  const last = data.points.length - 1;
  return {
    ...data,
    points: data.points.map((point, index) =>
      index === last
        ? { ...point, ...Object.fromEntries(changes.map((entry) => [entry.key, null])) }
        : point,
    ),
  };
}

/** Periods as drawn: all of them, up to the most this type of chart can draw. */
function drawable(spec: ChartSpec, { points, series }: ChartData): ChartData["points"] {
  const values = series.map((entry) => (point: Point) => numeric(point[entry.key]));
  // A stack peaks where its parts add up to most, which may be no part's own peak.
  const total = (point: Point) => {
    const parts = values.map((value) => value(point)).filter((part) => part !== null);
    return parts.length ? parts.reduce((sum, part) => sum + part, 0) : null;
  };
  return thinPoints(
    points,
    budgetOf(spec.type).points ?? 500,
    stackOf(spec) === "none" ? values : [...values, total],
  );
}

export function cartesianLayout(
  spec: ChartSpec,
  rows: readonly Row[],
  grain: TimeGrain | undefined,
): CartesianLayout {
  const display = spec.display;
  const x = spec.x ?? "period";
  const time = grain !== undefined || isDateColumn(rows, x);
  const data = withoutRunningChange(
    spec,
    chartData(spec, rows, { time, ...(grain ? { grain } : {}) }),
  );
  const { series } = data;
  const points = time ? drawable(spec, data) : data.points;
  // One point is a value, not a trend: draw it as a bar.
  const type =
    points.length === 1 && (spec.type === "line" || spec.type === "area") ? "bar" : spec.type;
  // A line joins its points, which reads as a trend: only over time. Across
  // categories a combo's lines are bars too, on their own axis when they read
  // differently (a share beside a count).
  const lines = new Set(time ? linesOf(spec) : []);
  const kindOf = (entry: Series): MarkKind =>
    type === "combo"
      ? lines.has(entry.measure)
        ? "line"
        : "bar"
      : type === "line" || type === "area"
        ? type
        : "bar";
  const right = new Set(rightAxisOf(spec, rows));
  // Each measure takes the palette's next colour; its earlier periods take
  // its colour, dashed, so a year ago reads as the same line, before.
  const previous = previousOf(spec);
  const dashOf = new Map([...previous.keys()].map((column, index) => [column, index]));
  const primary = series.filter((entry) => !previous.has(entry.measure));
  const colors = new Map(
    primary.map((entry, index) => [entry.key, colorOf(display, entry.name, index)]),
  );
  const partnerOf = (entry: Series) =>
    primary.find(
      (candidate) =>
        candidate.measure === previous.get(entry.measure) && candidate.split === entry.split,
    );
  const stack = stackOf({ ...spec, type });
  const drawnMarks: Mark[] = series.map((entry, index) => {
    const axis = right.has(entry.measure) ? "right" : "left";
    if (!previous.has(entry.measure))
      return { series: entry, kind: kindOf(entry), axis, color: colors.get(entry.key)! };
    const partner = partnerOf(entry);
    return {
      series: entry,
      // One point has no line to draw: its earlier value is a bar beside it, outlined in dashes.
      kind: points.length === 1 ? "bar" : "line",
      axis,
      color:
        display?.colors?.[entry.name] ??
        (partner ? colors.get(partner.key)! : colorOf(display, entry.name, index)),
      dash: PREVIOUS_DASHES[dashOf.get(entry.measure)! % PREVIOUS_DASHES.length],
    };
  });
  // Earlier periods are unstacked lines of raw values. On a 100% stack the
  // axis is shares of each period's total, where a raw value has no place
  // (and a share of last period's total would need its own stack), so the
  // overlay is left out there; the previous values stay in the table.
  const marks =
    stack === "percent"
      ? drawnMarks.filter((mark) => !previous.has(mark.series.measure))
      : drawnMarks;
  const anyBars = marks.some((mark) => mark.kind === "bar");
  const across =
    type !== "combo" &&
    anyBars &&
    !time &&
    (spec.orientation === "horizontal" ||
      (spec.orientation !== "vertical" &&
        (points.length > 8 || points.some((point) => formatLabel(point.x).length > 14))));

  const leftSeries = marks.filter((mark) => mark.axis === "left").map((mark) => mark.series);
  const rightSeries = marks.filter((mark) => mark.axis === "right").map((mark) => mark.series);
  // A stack's axis reaches its totals, which earlier periods aren't part of:
  // they're lines over the stack, so the axis reaches each of their own values.
  const stackedOf = (on: readonly Series[]) =>
    stack === "none" ? on : on.filter((entry) => !previous.has(entry.measure));
  const overlayOf = (on: readonly Series[]) =>
    stack === "none"
      ? []
      : on
          .filter((entry) => previous.has(entry.measure))
          .flatMap((entry) => points.map((point) => numeric(point[entry.key]) ?? 0));

  // Targets and averages, on the axis of the column they read (a constant, the left).
  const references: DrawnReference[] =
    stack === "percent"
      ? []
      : (spec.referenceLines ?? []).flatMap((line) => {
          const field = "field" in line ? line.field : undefined;
          const format = formatOf(spec, field ?? leftSeries[0]?.measure ?? "");
          const value = referenceValue(
            line,
            rows,
            field ? percentScale(rows, field, formatOf(spec, field)) : 1,
          );
          if (value === null) return [];
          const named =
            line.label ??
            ("field" in line
              ? `${AGGREGATE_WORDS[line.aggregate]} ${labelOf(spec, line.field)}`
              : "");
          const label = `${named}${named ? " " : ""}${formatAxis(value, format)}`;
          const axis: DrawnReference["axis"] = field && right.has(field) ? "right" : "left";
          return [{ value, label, axis }];
        });
  const reach = (axis: "left" | "right") =>
    references.filter((line) => line.axis === axis).map((line) => line.value);

  const left: ValueAxis =
    stack === "percent"
      ? { ticks: [0, 0.25, 0.5, 0.75, 1], domain: [0, 1], format: { kind: "percent" } }
      : valueAxis(
          points,
          stackedOf(leftSeries.length ? leftSeries : series),
          stack !== "none",
          display?.yAxis,
          leftSeries[0] ? formatOf(spec, leftSeries[0].measure) : spec.format,
          [...reach("left"), ...overlayOf(leftSeries.length ? leftSeries : series)],
        );
  const rightAxis = rightSeries.length
    ? valueAxis(
        points,
        rightSeries,
        false,
        display?.y2Axis,
        formatOf(spec, rightSeries[0]!.measure),
        reach("right"),
      )
    : null;

  // A period still running: lines get a dashed tail from the period before it.
  const partialAt = data.partial ? (points.at(-1)?.x ?? null) : null;
  // An earlier period has ended: its line has no running tail.
  const tails = marks.filter((mark) => mark.kind !== "bar" && !mark.dash);
  const drawn: DrawnPoint[] =
    partialAt && tails.length && points.length > 1
      ? points.map((point, index) => {
          const next: DrawnPoint = { ...point };
          for (const { series: entry } of tails) {
            next[tailKey(entry.key)] = index >= points.length - 2 ? point[entry.key]! : null;
            if (index === points.length - 1) next[entry.key] = null;
          }
          return next;
        })
      : [...points];

  return {
    data,
    x,
    time,
    marks,
    stack,
    across,
    points: drawn,
    partialAt,
    left,
    right: rightAxis,
    log: display?.yAxis?.scale === "log" && stack === "none",
    references,
  };
}

export type LegendItem = {
  readonly key: string;
  readonly name: string;
  readonly color: string;
  readonly dash?: string;
};

/**
 * The legend: an entry per mark, except an earlier period drawn for several
 * splits, which is one dashed note ("previous year") rather than every
 * split again; its colour pairs each dashed line with its split.
 */
export function legendItems(spec: ChartSpec, marks: readonly Mark[]): LegendItem[] {
  const dashed = new Map<string, Mark[]>();
  for (const mark of marks)
    if (mark.dash) dashed.set(mark.dash, [...(dashed.get(mark.dash) ?? []), mark]);
  const items: LegendItem[] = [];
  const noted = new Set<string>();
  for (const mark of marks) {
    const group = mark.dash ? dashed.get(mark.dash)! : [];
    const period = spec.previous?.[mark.series.measure]?.period;
    if (mark.dash && group.length > 1 && period) {
      if (noted.has(mark.dash)) continue;
      noted.add(mark.dash);
      items.push({
        key: `earlier-${mark.dash}`,
        name: period,
        color: "currentColor",
        dash: mark.dash,
      });
      continue;
    }
    items.push({
      key: mark.series.key,
      name: mark.series.name,
      color: mark.color,
      ...(mark.dash ? { dash: mark.dash } : {}),
    });
  }
  return items;
}

import { CHART_KINDS, type ChartShape } from "./kinds";
import { CHART_TYPES, type ChartSpec, type ChartType } from "./types";

/**
 * From a query to the charts it can be: its shape, the types that fit
 * it, and a spec re-encoded for another type. Pure, shared by the app's chart
 * rules (what is saved) and the answer card (what a viewer switches to).
 */

/** The parts of a query a chart cares about. */
export type QueryShape = {
  readonly dimensions?: readonly string[];
  readonly measures?: readonly string[];
  readonly by?: string;
  /** Its calculations (RFC 0026): a compare or shift gives a number its change. */
  readonly calculations?: readonly object[] | undefined;
};

/** The fields a chart can lay out along an axis: `period` with a time grain, then the dimensions. */
export function axisFields(query: QueryShape): string[] {
  return [...(query.by !== undefined ? ["period"] : []), ...(query.dimensions ?? [])];
}

/** A result's columns in the order the gateway returns them: `period`, the dimensions, the measures. */
export function resultFields(query: {
  readonly by?: string | null;
  readonly dimensions?: readonly string[];
  readonly measures?: readonly string[];
}): string[] {
  return [...(query.by ? ["period"] : []), ...(query.dimensions ?? []), ...(query.measures ?? [])];
}

export function shapeOf(query: QueryShape): ChartShape {
  return {
    axes: axisFields(query).length,
    // A filtered measure (a `filter` calculation) is a measure of its own.
    measures:
      (query.measures?.length ?? 0) +
      (query.calculations ?? []).filter((entry) => "filter" in entry).length,
    time: query.by !== undefined,
    compared: (query.calculations ?? []).some((entry) => "compare" in entry || "shift" in entry),
  };
}

/** The chart types a query can be drawn as, in picker order; always at least a table. */
export function chartTypesFor(query: QueryShape): ChartType[] {
  const shape = shapeOf(query);
  return CHART_TYPES.filter((type) => CHART_KINDS[type].fits(shape));
}

/** The types to offer for a result drawn as `current`: the ones that fit, with `current` first when it doesn't. */
export function viewsFor(query: QueryShape, current: ChartType): ChartType[] {
  const allowed = chartTypesFor(query);
  return allowed.includes(current) ? allowed : [current, ...allowed];
}

/**
 * Which axis field runs along x and which splits it, for a type: the spec's
 * own when they are fields of the query, otherwise the first and second axis
 * fields. A time grain the spec didn't know about (it names neither as
 * `period`) runs along x.
 */
export function encodingFor(
  type: ChartType,
  query: QueryShape,
  spec?: Pick<Partial<ChartSpec>, "x" | "series">,
): { x?: string; series?: string } {
  const { encoding } = CHART_KINDS[type];
  if (!encoding.axis) return {};
  const axes = axisFields(query);
  const knowsTime = spec?.x === "period" || spec?.series === "period";
  const x =
    spec?.x && axes.includes(spec.x) && (query.by === undefined || knowsTime) ? spec.x : axes[0];
  const rest = axes.filter((field) => field !== x);
  const series = !encoding.split
    ? undefined
    : spec?.series && rest.includes(spec.series)
      ? spec.series
      : rest[0];
  return { ...(x !== undefined ? { x } : {}), ...(series !== undefined ? { series } : {}) };
}

/** A chart drawn as another type: its look kept, its axis and split re-encoded for the query. */
export function chartAsType(spec: ChartSpec, query: QueryShape, type: ChartType): ChartSpec {
  const y = spec.y?.length ? spec.y : [...(query.measures ?? [])];
  const next: ChartSpec = {
    ...spec,
    type,
    // A number gives an earlier period as its measure's change, not a figure of its own.
    y: type === "kpi" && spec.previous ? y.filter((column) => !(column in spec.previous!)) : y,
  };
  const rest = { ...next };
  delete (rest as { x?: string }).x;
  delete (rest as { series?: string }).series;
  return { ...rest, ...encodingFor(type, query, spec) };
}

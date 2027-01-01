import { z } from "zod";
import { formatsByColumn } from "@hypequery/embed/internal/dashboard-lib/chart-look";
import {
  axisSchema,
  chartSpecSchema,
  displaySchema,
  tableOptionsSchema,
  type AnalysisTile,
  type ChartDisplay,
  type ChartSpec,
} from "./document";

/**
 * Changes to a chart from chat. An option left out stays as it is, one set to
 * null goes back to its default, and options that hold others (an axis, the
 * colours by series) change one by one: a title for the y axis keeps its range.
 */
type Clearable<T> = { [K in keyof T]?: T[K] | null | undefined };

/** An object schema whose every option may be left out or cleared with null. */
function clearable<S extends z.ZodRawShape>(schema: z.ZodObject<S>) {
  const shape = Object.fromEntries(
    Object.entries(schema.shape).map(([key, value]) => [key, (value as z.ZodType).nullish()]),
  );
  return z.object(shape).strict();
}

/** A map from column or series to its option, any of which null takes out. */
const clearableMap = (value: z.ZodType) =>
  z.record(z.string().max(130), value.nullable()).nullish();

const HEX = z.string().regex(/^#[0-9a-fA-F]{6}$/, "Use a colour like #2563eb.");
const axis = clearable(axisSchema).nullish();

export type DisplayPatch = Clearable<
  Omit<ChartDisplay, "xAxis" | "yAxis" | "y2Axis" | "colors"> & {
    xAxis: Clearable<NonNullable<ChartDisplay["xAxis"]>>;
    yAxis: Clearable<NonNullable<ChartDisplay["yAxis"]>>;
    y2Axis: Clearable<NonNullable<ChartDisplay["y2Axis"]>>;
    colors: Record<string, string | null>;
  }
>;

export type ChartPatch = Clearable<
  Omit<ChartSpec, "display" | "table" | "labels" | "formats"> & {
    display: DisplayPatch;
    table: Clearable<NonNullable<ChartSpec["table"]>>;
    labels: Record<string, string | null>;
    formats: Record<string, NonNullable<ChartSpec["format"]> | null>;
  }
>;

export const displayPatchSchema = clearable(displaySchema).extend({
  xAxis: axis,
  yAxis: axis,
  y2Axis: axis,
  colors: clearableMap(HEX),
}) as unknown as z.ZodType<DisplayPatch>;

export const chartPatchSchema = clearable(chartSpecSchema).extend({
  display: (displayPatchSchema as z.ZodType).nullish(),
  table: clearable(tableOptionsSchema)
    .extend({
      widths: clearableMap(z.number().int().min(40).max(800)),
      conditional: clearableMap(z.record(z.string(), z.unknown())),
    })
    .nullish(),
  labels: clearableMap(z.string().trim().min(1).max(120)),
  formats: clearableMap(chartSpecSchema.shape.format.unwrap()),
}) as unknown as z.ZodType<ChartPatch>;

/** The options that hold others, which change one by one; any other is replaced whole. */
interface Holds {
  readonly [key: string]: Holds;
}
const DISPLAY: Holds = { xAxis: {}, yAxis: {}, y2Axis: {}, colors: {} };
const CHART: Holds = {
  display: DISPLAY,
  table: { conditional: {}, widths: {} },
  labels: {},
  formats: {},
};

type Options = Readonly<Record<string, unknown>>;

function patched(current: Options, patch: Options, holds: Holds): Options {
  const next: Record<string, unknown> = { ...current };
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) continue;
    const inner = Object.hasOwn(holds, key) ? holds[key] : undefined;
    const merged =
      value !== null && inner
        ? patched((current[key] ?? {}) as Options, value as Options, inner)
        : value;
    // An option with nothing left in it is unset, as if it had never been.
    if (merged === null || (inner && !Object.keys(merged as Options).length)) delete next[key];
    else next[key] = merged;
  }
  return next;
}

export const patchDisplay = (current: ChartDisplay | undefined, patch: DisplayPatch) =>
  patched(current ?? {}, patch as Options, DISPLAY) as ChartDisplay;

/** A chart with chat's changes over it, for the chart rules to settle. */
export function patchChart(
  current: ChartSpec,
  patch: ChartPatch,
  query: AnalysisTile["query"],
): Partial<ChartSpec> {
  const { format, ...rest } = patch;
  const first = query.measures?.[0];
  // The chart's own `format` is its first measure's: said there, it holds over the saved one.
  const change =
    format !== undefined && first
      ? { ...rest, formats: { [first]: format, ...rest.formats } }
      : patch;
  return patched(formatsByColumn(current, query) as Options, change as Options, CHART);
}

/** What the change sets, without what it clears: what the chart must have columns for. */
export const settingsOf = (patch: ChartPatch): Partial<ChartSpec> =>
  patched({}, patch as Options, CHART);

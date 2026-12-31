import { z } from "zod";
import {
  calculationColumnNames,
  type QueryCalculation,
  type QueryLimitBy,
  type QueryOtherBucket,
} from "./calculations";
import { queryProtocolIssues } from "./query-protocol";
import {
  CHART_TYPES,
  type ChartDisplay as CoreChartDisplay,
  type ChartSpec as CoreChartSpec,
  type TableOptions as CoreTableOptions,
  type ValueFormat as CoreValueFormat,
} from "../../../charts/index";
import { eventTilesSchema } from "./event-tile";
import { timezoneSchema } from "./timezone";

export { isTimezoneName } from "./timezone";

/**
 * An analysis: a declarative, versioned set of tiles over the semantic layer
 * (decision 0015 §7). Nothing in it executes; the SDK renders it and each
 * tile runs as the dataset query it carries, so every number comes from rows.
 */

const identifier = z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,127}$/);
/** Local (`region`) or one-hop (`customer.segment`) field names. */
const fieldName = z
  .string()
  .regex(/^[A-Za-z_][A-Za-z0-9_]{0,127}(\.[A-Za-z_][A-Za-z0-9_]{0,127})?$/);

export const MAX_ANALYSIS_TILES = 24;

const scalar = z.union([z.string().max(256), z.number().finite(), z.boolean(), z.null()]);
/** A literal as the protocol carries it: a scalar, or a tagged list for `in` / `between`. */
const literalValue = z.union([
  scalar,
  z
    .object({
      $hypequery: z
        .object({
          type: z.literal("array"),
          version: z.literal(1),
          values: z.array(scalar).max(100),
        })
        .strict(),
    })
    .strict(),
]);
/**
 * `inDateRange` (RFC 0029) compares a time filter with a relative range such
 * as "last 3 months", which the executor resolves; Core's grammar checks the value.
 */
const operator = z.enum([
  "eq",
  "neq",
  "gt",
  "gte",
  "lt",
  "lte",
  "in",
  "notIn",
  "between",
  "like",
  "inDateRange",
]);
/** Null checks (RFC 0023) take no value; callers may use them only on filters that list them. */
export const NULL_CHECK_OPERATORS = ["isNull", "isNotNull"] as const;
const nullCheckOperator = z.enum(NULL_CHECK_OPERATORS);
const filterReference = z
  .object({
    kind: z.literal("reference"),
    name: z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,127}(\.[A-Za-z_][A-Za-z0-9_]{0,127})?$/),
  })
  .strict();

/**
 * A tile filter: the shapes the data plane accepts, a comparison of a field
 * with a literal or a null check with no right side. Fixed depth, so nothing
 * walks an unbounded tree. Whether the filter allows the operator is the data
 * plane's check, against the published contract.
 */
export const tileFilterSchema = z.union([
  z
    .object({
      kind: z.literal("comparison"),
      operator,
      left: filterReference,
      right: z.object({ kind: z.literal("literal"), value: literalValue }).strict(),
    })
    .strict(),
  z
    .object({ kind: z.literal("comparison"), operator: nullCheckOperator, left: filterReference })
    .strict(),
]);

/**
 * An and/or/not group of filters (RFC 0029): `operands` for and/or, a single
 * `operand` for not. Zod only recognises the group; Core's grammar checks it
 * whole, at any depth, with the query it is in (`queryProtocolIssues`).
 */
export type LogicalFilter =
  | {
      readonly kind: "logical";
      readonly operator: "and" | "or";
      readonly operands: readonly QueryFilter[];
    }
  | { readonly kind: "logical"; readonly operator: "not"; readonly operand: QueryFilter };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const logicalFilterSchema = z.custom<LogicalFilter>(
  (value) =>
    isRecord(value) &&
    value.kind === "logical" &&
    (value.operator === "and" || value.operator === "or" || value.operator === "not"),
  'A logical filter is {"kind":"logical","operator":"and"|"or","operands":[…]} or {"kind":"logical","operator":"not","operand":…}.',
);

/** A query's filter: a comparison or null check, or a logical group of them. */
export const queryFilterSchema = z.union([tileFilterSchema, logicalFilterSchema]);

/** A filter of a tile's query, which may be a logical group; `TileFilter` is always a comparison. */
export type QueryFilter = TileFilter | LogicalFilter;

/** Every comparison in a filter, through its logical groups. */
export function comparisonsOf(filter: QueryFilter): TileFilter[] {
  if (filter.kind !== "logical") return [filter];
  return filter.operator === "not"
    ? comparisonsOf(filter.operand)
    : filter.operands.flatMap((operand) => comparisonsOf(operand));
}

/** The filter names a query's filters read, logical groups included. */
export function filterNamesOf(filters: readonly QueryFilter[] | undefined): string[] {
  return [...new Set((filters ?? []).flatMap(comparisonsOf).map((filter) => filter.left.name))];
}

/** RFC 0026 query-scoped calculations: their shapes are Core's, checked with the whole query. */
const calculationSchema = z.custom<QueryCalculation>(
  (value) => isRecord(value) && typeof value.name === "string",
  "Each calculation is an object with a name and one of filter, shift, window, formula, compare, rank, share, total or nested.",
);
const limitBySchema = z.custom<QueryLimitBy>(
  isRecord,
  'limitBy is {"n": rows per group, "by": [dimensions]}.',
);
const otherSchema = z.custom<QueryOtherBucket>(
  isRecord,
  'other is {"dimension": …, "n": …, "measure": …, "label"?: …}.',
);

export const MAX_ANALYSIS_BYTES = 64 * 1024;

/**
 * A tile's query, in the request shape of the dataset's REST endpoint, so a
 * tile reproduces exactly as the API request it shows. Filters are protocol
 * comparison expressions; the data plane validates them against the contract.
 */
/**
 * The time grains a stored query may group by (`by`). Minute and hour stay
 * valid so saved tiles that have them still save, preview and run (the
 * runner groups them by day); only the grains offered for new tiles are
 * narrower (`OFFERED_GRAINS`).
 */
export const QUERY_GRAINS = ["minute", "hour", "day", "week", "month", "quarter", "year"] as const;

/** The grains the editor and chat offer for new tiles: dashboards group by day at the finest. */
export const OFFERED_GRAINS = ["day", "week", "month", "quarter", "year"] as const;

const havingSchema = z.discriminatedUnion("operator", [
  z
    .object({
      measure: fieldName,
      operator: z.enum(["eq", "neq", "gt", "gte", "lt", "lte"]),
      value: z.number().finite(),
    })
    .strict(),
  z
    .object({
      measure: fieldName,
      operator: z.literal("between"),
      value: z.tuple([z.number().finite(), z.number().finite()]),
    })
    .strict(),
  z
    .object({
      measure: fieldName,
      operator: z.enum(["in", "notIn"]),
      value: z.array(z.number().finite()).min(1).max(100),
    })
    .strict(),
]);

/**
 * Bounded, deterministic calculations over query rows. They deliberately
 * reference fields only: no executable expressions cross the trust boundary.
 */
export const queryTransformSchema = z.discriminatedUnion("op", [
  z
    .object({
      op: z.literal("derive"),
      name: identifier,
      operator: z.enum(["add", "subtract", "multiply", "divide"]),
      left: fieldName,
      right: fieldName,
    })
    .strict(),
  z
    .object({
      op: z.literal("compare"),
      periodField: fieldName,
      current: z.union([z.string().max(256), z.number().finite()]),
      previous: z.union([z.string().max(256), z.number().finite()]),
      measures: z.array(fieldName).min(1).max(10),
      groupBy: z.array(fieldName).max(10).default([]),
    })
    .strict(),
  z
    .object({
      op: z.literal("topN"),
      partitionBy: z.array(fieldName).max(10).default([]),
      orderBy: fieldName,
      direction: z.enum(["asc", "desc"]).default("desc"),
      limit: z.number().int().min(1).max(100),
      rankAs: identifier.optional(),
    })
    .strict(),
]);

export type QueryTransform = z.infer<typeof queryTransformSchema>;

export const tileQuerySchema = z
  .object({
    dimensions: z.array(fieldName).max(10).optional(),
    measures: z.array(fieldName).max(10).optional(),
    filters: z.array(queryFilterSchema).max(20).optional(),
    /** Named segments of the dataset (contract 3), AND-ed with the filters. */
    segments: z.array(identifier).max(10).optional(),
    having: z.array(havingSchema).max(20).optional(),
    orderBy: z
      .array(z.object({ field: fieldName, direction: z.enum(["asc", "desc"]) }).strict())
      .max(5)
      .optional(),
    by: z.enum(QUERY_GRAINS).optional(),
    /** The time axis for `by`, `fill` and calculations: the time field or an alternate (contract 3). */
    timeKey: identifier.optional(),
    /** Every `by` period of a bounded range, empty ones included (RFC 0029). */
    fill: z.boolean().optional(),
    timezone: timezoneSchema.optional(),
    limit: z.number().int().min(1).max(10_000).optional(),
    /** Query-scoped calculations (RFC 0026, contract 3): one column each, or three per compare measure. */
    calculations: z.array(calculationSchema).max(20).optional(),
    /** The first `n` rows of each group, in `orderBy` order (contract 3). */
    limitBy: limitBySchema.optional(),
    /** The top `n` values of a dimension, the rest as one row (contract 3). */
    other: otherSchema.optional(),
    transforms: z.array(queryTransformSchema).max(8).optional(),
  })
  .strict()
  .refine(
    (query) =>
      (query.dimensions?.length ?? 0) +
        (query.measures?.length ?? 0) +
        (query.calculations?.length ?? 0) >
      0,
    "Select at least one dimension, measure or calculation.",
  )
  .refine(
    (query) => {
      const selected = new Set([
        ...(query.measures ?? []),
        ...calculationColumnNames(query.calculations),
      ]);
      return (query.having ?? []).every((condition) => selected.has(condition.measure));
    },
    { message: "Having conditions must use a selected measure.", path: ["having"] },
  )
  .superRefine((query, ctx) => {
    const problem = compareGroupingProblem(query);
    if (problem) ctx.addIssue({ code: "custom", message: problem, path: ["transforms"] });
    // Without a release to ask, the widest grammar (extension 2); run_query and
    // the tile runner check again under the release's own extension.
    for (const issue of queryProtocolIssues(query))
      ctx.addIssue({ code: "custom", message: issue.message, path: issue.path });
  });

/**
 * A compare matches one row per group and period, so its groupBy must cover
 * every grouping column of its input other than the period: otherwise rows
 * that differ only by an ungrouped dimension collide. Summing them instead
 * would be wrong for measures that don't add up (averages, distinct counts).
 */
function compareGroupingProblem(query: {
  readonly by?: string | undefined;
  readonly dimensions?: readonly string[] | undefined;
  readonly transforms?: readonly QueryTransform[] | undefined;
}): string | null {
  let dimensions = [...(query.by ? ["period"] : []), ...(query.dimensions ?? [])];
  for (const [index, transform] of (query.transforms ?? []).entries()) {
    if (transform.op !== "compare") continue;
    const missing = dimensions.filter(
      (field) => field !== transform.periodField && !transform.groupBy.includes(field),
    );
    if (missing.length)
      return (
        `Compare (transforms[${index}]) must group by every dimension other than its periodField "${transform.periodField}"; ` +
        `missing: ${missing.join(", ")}. Add ${missing.length > 1 ? "them" : "it"} to the compare's groupBy, ` +
        `or remove ${missing.length > 1 ? "them" : "it"} from the query's dimensions to compare totals.`
      );
    dimensions = [...transform.groupBy];
  }
  return null;
}

/** The chart types, from the chart core (`@hypequery/embed/internal/charts`): one list everywhere. */
export { CHART_TYPES };

const valueFormatSchema = z
  .object({
    kind: z.enum(["number", "currency", "percent"]),
    currency: z
      .string()
      .regex(/^[A-Z]{3}$/)
      .optional(),
    decimals: z.number().int().min(0).max(6).optional(),
    /** Read short: "$1.2M", "45K". */
    compact: z.boolean().optional(),
    /** A change: "+12.5%", so a rise and a fall read apart. */
    signed: z.boolean().optional(),
    /** A computed ratio (a % change, a share): 0–1 always, never read as a whole percent. */
    fraction: z.boolean().optional(),
  })
  .strict();

const hexColor = z.string().regex(/^#[0-9a-fA-F]{6}$/);
const axisSchema = z
  .object({
    show: z.boolean().optional(),
    title: z.string().trim().max(60).optional(),
    min: z.number().finite().optional(),
    max: z.number().finite().optional(),
    scale: z.enum(["linear", "log"]).optional(),
  })
  .strict();

/**
 * How a chart looks, per tile, over the dashboard's own defaults.
 * Everything is optional: unset reads as the renderer's automatic choice.
 */
export const displaySchema = z
  .object({
    legend: z.enum(["auto", "top", "bottom", "right", "none"]).optional(),
    xAxis: axisSchema.optional(),
    yAxis: axisSchema.optional(),
    /** The second value axis, on a combo chart's right. */
    y2Axis: axisSchema.optional(),
    grid: z.enum(["horizontal", "vertical", "both", "none"]).optional(),
    gridStyle: z.enum(["solid", "dashed", "dotted"]).optional(),
    curve: z.enum(["smooth", "straight", "step"]).optional(),
    lineWidth: z.number().int().min(1).max(4).optional(),
    lineStyle: z.enum(["solid", "dashed", "dotted"]).optional(),
    markers: z.enum(["auto", "on", "off"]).optional(),
    /** Values written on bars, points and slices. */
    dataLabels: z.boolean().optional(),
    /** A preset palette (theme.ts) for this chart's series. */
    palette: identifier.optional(),
    /** Colours pinned to series, by the series' name (a measure label or a value). */
    colors: z
      .record(z.string().max(120), hexColor)
      .refine((colors) => Object.keys(colors).length <= 40)
      .optional(),
    /** Categories drawn before the rest go to "Other" or the table. */
    topN: z.number().int().min(1).max(50).optional(),
    /** Category order: by the first measure, or by the label. */
    order: z.enum(["value-desc", "value-asc", "label"]).optional(),
  })
  .strict();

const toneSchema = z.enum(["positive", "negative", "warning"]);

/** How a numeric column's cells are coloured (`ColumnRule` in the chart core). */
const columnRuleSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("scale"), reverse: z.boolean().optional() }).strict(),
  z.object({ kind: z.literal("delta"), invert: z.boolean().optional() }).strict(),
  z
    .object({
      kind: z.literal("threshold"),
      rules: z
        .array(
          z
            .object({
              operator: z.enum(["gt", "gte", "lt", "lte", "eq"]),
              value: z.number().finite(),
              tone: toneSchema,
            })
            .strict(),
        )
        .min(1)
        .max(5),
    })
    .strict(),
]);

/** A target or a column's average, drawn across a line or bar chart. */
const referenceLineSchema = z.union([
  z
    .object({ value: z.number().finite(), label: z.string().trim().min(1).max(60).optional() })
    .strict(),
  z
    .object({
      field: fieldName,
      aggregate: z.enum(["avg", "min", "max", "median"]),
      label: z.string().trim().min(1).max(60).optional(),
    })
    .strict(),
]);

/** How a table reads. */
export const tableOptionsSchema = z
  .object({
    totals: z.enum(["none", "top", "bottom"]).optional(),
    /** Leading columns that stay put while the table scrolls sideways. */
    frozen: z.number().int().min(0).max(3).optional(),
    border: z.enum(["rows", "grid", "none"]).optional(),
    /** Column widths in pixels, by column. */
    widths: z
      .record(z.string().max(130), z.number().int().min(40).max(800))
      .refine((widths) => Object.keys(widths).length <= 40)
      .optional(),
    pageSize: z.union([z.literal(10), z.literal(25), z.literal(50), z.literal(100)]).optional(),
    sort: z
      .object({ field: z.string().max(130), direction: z.enum(["asc", "desc"]) })
      .strict()
      .optional(),
    density: z.enum(["compact", "normal"]).optional(),
    /** Cells coloured by value, by column (AN-V2). */
    conditional: z
      .record(fieldName, columnRuleSchema)
      .refine((rules) => Object.keys(rules).length <= 40)
      .optional(),
  })
  .strict();

/** How a tile is drawn. Labels and numbers come from the rows, never from here. */
export const chartSpecSchema = z
  .object({
    type: z.enum(CHART_TYPES),
    x: fieldName.optional(),
    /** Value columns: measures and calculation columns (a compare adds three per measure). */
    y: z.array(fieldName).max(40).optional(),
    series: fieldName.optional(),
    /** Each measure beside its previous period or year, dashed: needs a compare or shift calculation. */
    compare: z.enum(["previous-period", "previous-year"]).optional(),
    /** Values on one chart, or one small chart each (AN-V1). */
    layout: z.enum(["overlay", "small-multiples"]).optional(),
    /** Columns holding a measure's earlier value, from the query's calculations (the chart rules set it). */
    previous: z
      .record(
        fieldName,
        z.object({ of: fieldName, period: z.string().trim().min(1).max(60) }).strict(),
      )
      .refine((previous) => Object.keys(previous).length <= 20)
      .optional(),
    /** Targets and averages across a line or bar chart. */
    referenceLines: z.array(referenceLineSchema).max(5).optional(),
    format: valueFormatSchema.optional(),
    /** How fields read: the data model's labels, or the tile's own names for them. */
    labels: z
      .record(fieldName, z.string().trim().min(1).max(120))
      .refine((labels) => Object.keys(labels).length <= 40)
      .optional(),
    /** Each measure's format, when they differ. */
    formats: z
      .record(fieldName, valueFormatSchema)
      .refine((formats) => Object.keys(formats).length <= 40)
      .optional(),
    /** Measures whose values add up (sums and counts), so they may be stacked. */
    additive: z.array(fieldName).max(10).optional(),
    /** Bars and areas side by side, stacked, or stacked to 100%. */
    stack: z.enum(["none", "stacked", "percent"]).optional(),
    /** Bars up (vertical) or across (horizontal); automatic when unset. */
    orientation: z.enum(["vertical", "horizontal"]).optional(),
    /** On a combo chart, the measures drawn as lines; the others are bars. */
    lines: z.array(fieldName).max(40).optional(),
    /** Measures read against the second value axis, on the right. */
    rightAxis: z.array(fieldName).max(40).optional(),
    display: displaySchema.optional(),
    table: tableOptionsSchema.optional(),
  })
  .strict();

/** A tile's chart height in pixels, when dragged to its own size. */
export const MIN_TILE_HEIGHT = 80;
/** A small tile's chart height: the S of a tile's S, M and T heights. */
export const SMALL_TILE_HEIGHT = 140;
export const MAX_TILE_HEIGHT = 900;

/**
 * How much room a tile takes: `w` columns of a four-column grid (fewer on
 * small screens, where it clamps) and `h` 1 for normal or 2 for tall. Absent,
 * a tile sizes by its chart type.
 */
export const tileLayoutSchema = z
  .object({
    w: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4)]).optional(),
    h: z.union([z.literal(1), z.literal(2)]).optional(),
    /**
     * The chart's own height in pixels, from dragging the tile's corner;
     * over `h` when set. Rounded to 20px.
     */
    height: z.number().int().min(MIN_TILE_HEIGHT).max(MAX_TILE_HEIGHT).optional(),
  })
  .strict();

export const tileSchema = z
  .object({
    id: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
    title: z.string().trim().min(1).max(120),
    /** The tile shows without its title, which still names it, e.g. to screen readers. */
    hideTitle: z.boolean().optional(),
    dataset: identifier,
    query: tileQuerySchema,
    chart: chartSpecSchema,
    layout: tileLayoutSchema.optional(),
    /** Dashboard filters this tile doesn't take, e.g. an all-regions total. */
    ignoreFilters: z.array(fieldName).max(10).optional(),
    /** The dashboard's date range doesn't narrow this tile. */
    ignoreDateRange: z.boolean().optional(),
    /** No dashboard filter narrows this tile, its date range included, now or as they change. */
    ignoreDashboardFilters: z.boolean().optional(),
    /**
     * This tile beside its previous period or year, as the dashboard's date
     * range sets it: a chart along time draws the earlier period dashed, a
     * number shows its change (`takesCompare` says which tiles can).
     */
    compare: z.enum(["previous-period", "previous-year"]).optional(),
  })
  .strict();

/**
 * Applied to every tile whose dataset declares the filter; others are left
 * alone. A null check has no value, and runs only where the filter lists it.
 */
/** The operators a shared filter compares with; the null checks take no value. */
export const SHARED_FILTER_OPERATORS = [
  "eq",
  "neq",
  "in",
  "notIn",
  "gt",
  "gte",
  "lt",
  "lte",
  "between",
] as const;

/** One dashboard filter condition: a filter, its operator and (but for null checks) a value. */
export const sharedConditionSchema = z.union([
  z
    .object({
      filter: fieldName,
      operator: z.enum(SHARED_FILTER_OPERATORS),
      value: z.union([scalar, z.array(scalar).max(100)]),
    })
    .strict(),
  z.object({ filter: fieldName, operator: nullCheckOperator }).strict(),
]);

/** The most conditions one "any of" group on the filter bar holds. */
export const MAX_GROUP_CONDITIONS = 10;

/**
 * A dashboard filter: one condition, or an "any of" group of conditions
 * ("plan is Pro or country is US"). The bar's entries hold together
 * (AND); a group holds when any of its conditions does. A group reaches a
 * tile whole or not at all: dropping one of its conditions would narrow the
 * tile to something the viewer didn't ask for. One level only, so the bar
 * and the URL stay flat; a group of one is that condition.
 */
export const sharedFilterSchema = z.union([
  sharedConditionSchema,
  z.object({ any: z.array(sharedConditionSchema).min(1).max(MAX_GROUP_CONDITIONS) }).strict(),
]);

export const MAX_PINNED_FILTERS = 6;

/** A dashboard's comparisons, in menu order (AN-V2). */
export const DASHBOARD_COMPARES = ["previous-period", "previous-year"] as const;
export type DashboardCompare = (typeof DASHBOARD_COMPARES)[number];

/** A dashboard's relative date ranges, in menu order. */
export const DATE_PRESET_NAMES = [
  "last-hour",
  "last-24-hours",
  "today",
  "last-7-days",
  "last-30-days",
  "last-90-days",
  "month-to-date",
  "quarter-to-date",
  "year-to-date",
  "last-12-months",
] as const;

export const dateRangeSchema = z.union([
  z
    .object({
      preset: z.enum(DATE_PRESET_NAMES),
    })
    .strict(),
  z
    .object({ from: z.string().date(), to: z.string().date() })
    .strict()
    .refine((range) => range.from <= range.to, "The range must start before it ends."),
]);

export const analysisDocumentSchema = z
  .object({
    version: z.literal(1),
    title: z.string().trim().min(1).max(120),
    description: z.string().trim().max(500).optional(),
    tiles: z
      .array(tileSchema)
      .max(MAX_ANALYSIS_TILES)
      .refine(
        (tiles) => new Set(tiles.map((tile) => tile.id)).size === tiles.length,
        "Tile ids must be unique.",
      ),
    filters: z.array(sharedFilterSchema).max(10).default([]),
    dateRange: dateRangeSchema.optional(),
    /**
     * Filters shown on the bar ready to pick, with no value yet (e.g. plan,
     * currency): the ones people slice this by. They narrow nothing until set.
     */
    pinnedFilters: z.array(fieldName).max(MAX_PINNED_FILTERS).optional(),
    /** Every chart's display defaults; a tile's own options win. */
    display: displaySchema.optional(),
    /** AN-V3: funnel and retention tiles, beside the dataset tiles (`event-tile.ts`). */
    eventTiles: eventTilesSchema.optional(),
    /**
     * Before tiles compared themselves: the dashboard's default comparison.
     * Read once into each tile that takes it (`withTileCompares`); never written.
     */
    compare: z.enum(DASHBOARD_COMPARES).optional(),
  })
  .strict()
  .refine(
    (document) =>
      new TextEncoder().encode(JSON.stringify(document)).byteLength <= MAX_ANALYSIS_BYTES,
    "The analysis is too large.",
  )
  // Postgres jsonb can't store NUL, raw or escaped.
  .refine(
    (document) => !JSON.stringify(document).includes("\\u0000"),
    "Text can't contain NUL characters.",
  );

export type AnalysisDocument = z.infer<typeof analysisDocumentSchema>;
export type AnalysisTile = AnalysisDocument["tiles"][number];
/** Canonical public names; the analysis names remain internal storage-model aliases. */
export type DashboardDocument = AnalysisDocument;
export type DashboardTile = AnalysisTile;
export type TileFilter = z.infer<typeof tileFilterSchema>;
export type ChartSpec = z.infer<typeof chartSpecSchema>;
export type TileLayout = z.infer<typeof tileLayoutSchema>;
export type ChartDisplay = z.infer<typeof displaySchema>;
export type TableOptions = z.infer<typeof tableOptionsSchema>;
export type ValueFormat = z.infer<typeof valueFormatSchema>;

/*
 * The schemas above validate the chart core's spec types; these fail to
 * compile if either side gains or loses a field, so the two can't drift.
 */
type SameKeys<A, B> = [Exclude<keyof A, keyof B> | Exclude<keyof B, keyof A>] extends [never]
  ? true
  : never;
const sameKeys = <A, B>(check: SameKeys<A, B>) => check;
sameKeys<ChartSpec, CoreChartSpec>(true);
sameKeys<ChartDisplay, CoreChartDisplay>(true);
sameKeys<TableOptions, CoreTableOptions>(true);
sameKeys<ValueFormat, CoreValueFormat>(true);

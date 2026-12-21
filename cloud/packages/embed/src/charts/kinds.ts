import type { ChartType } from "./types";

/**
 * What each chart type is and can do: the one place that says which
 * query shapes a type draws, which fields it lays out, which options the
 * editor offers for it and how a viewer can interact with it. Pure data, so
 * the app's server (chart rules, schema), its editor and the renderer all read
 * the same answers. Drawing lives in `ui/charts`, one view per type.
 *
 * To add a chart type: add it to `CHART_TYPES` (types.ts), describe it here,
 * and give it a view in `ui/charts/registry.tsx`. Everything else follows.
 */

/**
 * A query's shape as charts see it: fields along an axis (a time grain
 * counts), measures, whether the axis is a time grain (`by`), and whether
 * the query compares with an earlier period (a compare or shift calculation).
 */
export type ChartShape = {
  readonly axes: number;
  readonly measures: number;
  readonly time?: boolean;
  readonly compared?: boolean;
};

/**
 * Groups of options the editor offers, each a section of the Display tab or a
 * control of the Data tab's layout.
 */
export type ChartOption =
  /** Legend position or off. */
  | "legend"
  /** Axis titles, show/hide, value bounds and log scale. */
  | "axes"
  /** Gridlines and their style. */
  | "grid"
  /** Line shape, width, style and point markers. */
  | "lines"
  /** Values written on the chart. */
  | "labels"
  /** Category order and how many are shown. */
  | "categories"
  /** A palette and colours pinned to series. */
  | "colors"
  /** Side by side, stacked or 100%. */
  | "stacking"
  /** Bars up or across. */
  | "orientation"
  /** Each measure drawn as a bar or a line. */
  | "mix"
  /** Measures read on a second axis. */
  | "right-axis"
  /** Totals, borders, frozen columns, page size, density. */
  | "table";

/** How a type draws, for its loading placeholder and shared styling. */
export type ChartFamily = "number" | "cartesian" | "parts" | "matrix" | "table";

/** How much of a result a chart shows; past it, "Other", paging or a coarser grain. */
export type ChartBudget = {
  /** Categories along the axis (or slices, steps, rows) before the rest go to "Other". */
  readonly categories?: number;
  /** Values of the split before the rest go to "Other". */
  readonly series?: number;
  /** Periods over time; past it the grain steps up (day to week to month…). */
  readonly points?: number;
  /** Table rows per page. */
  readonly pageSize?: number;
  /** Pivot or heatmap columns before the rest go to "Other". */
  readonly columns?: number;
};

/** The deepest a table pages; past it, the download has the rest. */
export const MAX_TABLE_ROWS = 10_000;

export type ChartKind = {
  readonly type: ChartType;
  readonly label: string;
  /** One line on what it shows best, for pickers. */
  readonly hint: string;
  readonly family: ChartFamily;
  /** Whether a query of this shape can be drawn honestly as this type. */
  readonly fits: (shape: ChartShape) => boolean;
  /**
   * The fields it lays out, named as the editor names them, or null when it
   * doesn't: `axis` is the query's first axis field (x, the parts, a pivot's
   * rows), `split` its second (series, a pivot's columns, a heatmap's rows).
   */
  readonly encoding: { readonly axis: string | null; readonly split: string | null };
  readonly options: readonly ChartOption[];
  /** Clicking a category can filter the dashboard by it. */
  readonly selectable: boolean;
  /** Dragging across a time axis can zoom the date range. */
  readonly zoomable: boolean;
  /**
   * What a reader can take in: the server asks for no more, ranking
   * the rest into "Other" or paging it, and the views cap to the same.
   */
  readonly budget: ChartBudget;
  /** How a tile of this type is sized until someone sizes it: columns of four, and whether it can be tall. */
  readonly tile: { readonly width: 1 | 2 | 4; readonly tall: boolean };
};

const CARTESIAN: readonly ChartOption[] = [
  "legend",
  "axes",
  "grid",
  "labels",
  "colors",
  "right-axis",
];

/** One or two fields along an axis: the second splits it into series. */
const alongAxis = ({ axes, measures }: ChartShape) => measures > 0 && (axes === 1 || axes === 2);
/** Parts of a whole: one measure across a field's values, or several measures as the parts. */
const parts = ({ axes, measures }: ChartShape) =>
  (axes === 1 && measures === 1) || (axes === 0 && measures > 1);

export const CHART_KINDS: Readonly<Record<ChartType, ChartKind>> = {
  kpi: {
    type: "kpi",
    label: "Number",
    hint: "One figure per measure, with its change where the query compares.",
    family: "number",
    // Over time only to give the latest period's change against an earlier one (AN-V1).
    fits: ({ axes, measures, time, compared }) =>
      measures > 0 && (axes === 0 || (axes === 1 && !!time && !!compared)),
    encoding: { axis: null, split: null },
    options: [],
    selectable: false,
    zoomable: false,
    budget: {},
    tile: { width: 1, tall: false },
  },
  line: {
    type: "line",
    label: "Line",
    hint: "A trend over time or an ordered axis.",
    family: "cartesian",
    fits: alongAxis,
    encoding: { axis: "Along", split: "Split by" },
    options: [...CARTESIAN, "lines"],
    selectable: true,
    zoomable: true,
    budget: { series: 6, points: 500 },
    tile: { width: 2, tall: true },
  },
  area: {
    type: "area",
    label: "Area",
    hint: "A trend, with how the parts add up.",
    family: "cartesian",
    fits: alongAxis,
    encoding: { axis: "Along", split: "Split by" },
    options: [...CARTESIAN, "lines", "stacking"],
    selectable: true,
    zoomable: true,
    budget: { series: 6, points: 500 },
    tile: { width: 2, tall: true },
  },
  bar: {
    type: "bar",
    label: "Bar",
    hint: "Compare categories.",
    family: "cartesian",
    fits: alongAxis,
    encoding: { axis: "Along", split: "Split by" },
    options: [...CARTESIAN, "stacking", "orientation", "categories"],
    selectable: true,
    zoomable: true,
    budget: { categories: 15, series: 6, points: 400 },
    tile: { width: 2, tall: true },
  },
  "stacked-bar": {
    type: "stacked-bar",
    label: "Stacked bar",
    hint: "Categories, with how the parts add up.",
    family: "cartesian",
    // Something to stack: a split, or several measures.
    fits: ({ axes, measures }) => measures > 0 && ((axes === 1 && measures > 1) || axes === 2),
    encoding: { axis: "Along", split: "Split by" },
    options: [...CARTESIAN, "stacking", "orientation", "categories"],
    selectable: true,
    zoomable: true,
    budget: { categories: 15, series: 6, points: 400 },
    tile: { width: 2, tall: true },
  },
  combo: {
    type: "combo",
    label: "Bar and line",
    hint: "Two measures on different scales, e.g. revenue and orders.",
    family: "cartesian",
    fits: ({ axes, measures }) => axes === 1 && measures > 1,
    encoding: { axis: "Along", split: null },
    options: [...CARTESIAN, "lines", "mix", "categories"],
    selectable: true,
    zoomable: true,
    budget: { categories: 15, points: 400 },
    tile: { width: 2, tall: true },
  },
  pie: {
    type: "pie",
    label: "Pie",
    hint: "Shares of a whole, a few parts.",
    family: "parts",
    fits: parts,
    encoding: { axis: "Slices", split: null },
    options: ["legend", "labels", "categories", "colors"],
    selectable: true,
    zoomable: false,
    budget: { categories: 8 },
    tile: { width: 2, tall: true },
  },
  donut: {
    type: "donut",
    label: "Donut",
    hint: "Shares of a whole, with the total in the middle.",
    family: "parts",
    fits: parts,
    encoding: { axis: "Slices", split: null },
    options: ["legend", "labels", "categories", "colors"],
    selectable: true,
    zoomable: false,
    budget: { categories: 8 },
    tile: { width: 2, tall: true },
  },
  funnel: {
    type: "funnel",
    label: "Funnel",
    hint: "Steps in order, with each step's conversion.",
    family: "parts",
    fits: parts,
    encoding: { axis: "Steps", split: null },
    options: ["colors"],
    selectable: false,
    zoomable: false,
    budget: { categories: 12 },
    tile: { width: 2, tall: true },
  },
  heatmap: {
    type: "heatmap",
    label: "Heatmap",
    hint: "A measure across two fields: darker is more.",
    family: "matrix",
    fits: ({ axes, measures }) => axes === 2 && measures > 0,
    encoding: { axis: "Columns", split: "Rows" },
    options: ["labels", "colors"],
    selectable: false,
    zoomable: false,
    budget: { categories: 40, columns: 60, points: 60 },
    tile: { width: 4, tall: true },
  },
  pivot: {
    type: "pivot",
    label: "Pivot table",
    hint: "One field down the side, another across the top.",
    family: "table",
    fits: ({ axes, measures }) => axes >= 1 && measures > 0,
    encoding: { axis: "Rows", split: "Columns" },
    options: ["table"],
    selectable: false,
    zoomable: false,
    budget: { pageSize: 25, columns: 40, points: 40 },
    tile: { width: 4, tall: true },
  },
  table: {
    type: "table",
    label: "Table",
    hint: "Every row and column.",
    family: "table",
    fits: () => true,
    encoding: { axis: null, split: null },
    options: ["table"],
    selectable: false,
    zoomable: false,
    budget: { pageSize: 10 },
    tile: { width: 4, tall: true },
  },
};

/** Rows on a table's or pivot's page when the chart sets none: 10 for a table, 25 for a pivot. */
export function defaultPageSize(type: ChartType): number {
  return CHART_KINDS[type].budget.pageSize ?? CHART_KINDS.table.budget.pageSize ?? 10;
}

/** Whether the editor offers this option for this type. */
export const offers = (type: ChartType, option: ChartOption) =>
  CHART_KINDS[type].options.includes(option);

/** A chart's budget, with a tile's own top N (`display.topN`) over its categories. */
export function budgetOf(type: ChartType, topN?: number): ChartBudget {
  const budget = CHART_KINDS[type].budget;
  return topN && budget.categories ? { ...budget, categories: topN } : budget;
}

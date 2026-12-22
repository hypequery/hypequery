/**
 * The chart spec: how a tile or answer is drawn. One definition, used by
 * the renderer here, by the app's document schema (which validates the same
 * shape with zod and checks it matches these keys) and by the wire protocol.
 * Labels and numbers always come from result rows, never from the spec.
 */

/** Every chart type, in the order pickers list them. Add one here and in `kinds.ts`. */
export const CHART_TYPES = [
  "kpi",
  "line",
  "area",
  "bar",
  "stacked-bar",
  "combo",
  "pie",
  "donut",
  "funnel",
  "heatmap",
  "pivot",
  "table",
] as const;

export type ChartType = (typeof CHART_TYPES)[number];

export type ValueFormat = {
  readonly kind: "number" | "currency" | "percent";
  readonly currency?: string;
  readonly decimals?: number;
  /** Read short: "$1.2M", "45K". */
  readonly compact?: boolean;
  /** A change: "+12.5%", "−$40", so a rise and a fall read apart. */
  readonly signed?: boolean;
  /**
   * A percent that is a computed ratio (a % change, a share): always 0–1, so
   * 2.4 reads +240%, never guessed to be a whole percent stored as 0–100.
   */
  readonly fraction?: boolean;
};

export type AxisOptions = {
  readonly show?: boolean;
  readonly title?: string;
  readonly min?: number;
  readonly max?: number;
  readonly scale?: "linear" | "log";
};

/** How a chart looks; unset reads as the renderer's automatic choice. */
export type ChartDisplay = {
  readonly legend?: "auto" | "top" | "bottom" | "right" | "none";
  readonly xAxis?: AxisOptions;
  readonly yAxis?: AxisOptions;
  readonly y2Axis?: AxisOptions;
  readonly grid?: "horizontal" | "vertical" | "both" | "none";
  readonly gridStyle?: "solid" | "dashed" | "dotted";
  readonly curve?: "smooth" | "straight" | "step";
  readonly lineWidth?: number;
  readonly lineStyle?: "solid" | "dashed" | "dotted";
  readonly markers?: "auto" | "on" | "off";
  readonly dataLabels?: boolean;
  /** A palette the host resolves into `--chart-*` colours; the renderer ignores it. */
  readonly palette?: string;
  /** Colours pinned to series, by the series' name. */
  readonly colors?: Readonly<Record<string, string>>;
  readonly topN?: number;
  readonly order?: "value-desc" | "value-asc" | "label";
};

/** How a table reads. */
export type TableOptions = {
  readonly totals?: "none" | "top" | "bottom";
  readonly frozen?: number;
  readonly border?: "rows" | "grid" | "none";
  readonly widths?: Readonly<Record<string, number>>;
  readonly pageSize?: 10 | 25 | 50 | 100;
  readonly sort?: { readonly field: string; readonly direction: "asc" | "desc" };
  readonly density?: "compact" | "normal";
  /** Cells coloured by their value, by column: a colour scale, thresholds or a change's sign. */
  readonly conditional?: Readonly<Record<string, ColumnRule>>;
};

/** How a tone reads: good, bad, or worth a look. */
export type Tone = "positive" | "negative" | "warning";

/**
 * How a numeric column's cells are coloured (AN-V2):
 * - `scale`: shaded from its lowest to its highest value (`reverse` for low is good);
 * - `delta`: green above zero, red below (`invert` when a fall is good, e.g. churn);
 * - `threshold`: the first rule a value meets gives its tone.
 */
export type ColumnRule =
  | { readonly kind: "scale"; readonly reverse?: boolean }
  | { readonly kind: "delta"; readonly invert?: boolean }
  | {
      readonly kind: "threshold";
      readonly rules: {
        readonly operator: "gt" | "gte" | "lt" | "lte" | "eq";
        readonly value: number;
        readonly tone: Tone;
      }[];
    };

/** A horizontal line across a line or bar chart: a target, or a column's average. */
export type ReferenceLine =
  | { readonly value: number; readonly label?: string }
  | {
      /** A value column of the result, e.g. `revenue`. */
      readonly field: string;
      readonly aggregate: "avg" | "min" | "max" | "median";
      readonly label?: string;
    };

/** An earlier period's value of a measure, as a shift or compare calculation returns it. */
export type PreviousColumn = {
  /** The measure it is the earlier value of. */
  readonly of: string;
  /** How the period reads: "previous month", "previous year", "3 months earlier". */
  readonly period: string;
};

/** How an answer is drawn. Labels and numbers always come from the rows. */
export type ChartSpec = {
  readonly type: ChartType;
  readonly x?: string;
  readonly y?: readonly string[];
  readonly series?: string;
  /**
   * Draw the query's comparison with the previous period or year: each
   * measure with its earlier value, dashed beside it. Needs a compare or shift
   * calculation for it in the query (AN-V1).
   */
  readonly compare?: "previous-period" | "previous-year";
  /**
   * Several values on one chart (`overlay`, a second axis when their units
   * differ) or one small chart each (`small-multiples`). Unset: one chart,
   * unless values on different scales would squash each other.
   */
  readonly layout?: "overlay" | "small-multiples";
  /**
   * Value columns holding an earlier period's value of another, from the
   * query's shift and compare calculations: drawn dashed in that measure's
   * colour, and a number's change. The chart rules set it from the query.
   */
  readonly previous?: Readonly<Record<string, PreviousColumn>>;
  /** Targets and averages drawn across line and bar charts. */
  readonly referenceLines?: readonly ReferenceLine[];
  readonly format?: ValueFormat;
  /** How fields read, from the data model ("Total revenue" for total_revenue). */
  readonly labels?: Readonly<Record<string, string>>;
  /** Each measure's format, when they differ. */
  readonly formats?: Readonly<Record<string, ValueFormat>>;
  /** Measures whose values add up (sums and counts), so they may be stacked. */
  readonly additive?: readonly string[];
  readonly stack?: "none" | "stacked" | "percent";
  readonly orientation?: "vertical" | "horizontal";
  /** Combo charts: the measures drawn as lines; the rest are bars. */
  readonly lines?: readonly string[];
  /** Measures read against a second value axis on the right. */
  readonly rightAxis?: readonly string[];
  readonly display?: ChartDisplay;
  readonly table?: TableOptions;
};

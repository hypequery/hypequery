import { calculationColumnNames, type QueryCalculation } from "../lib/calculations";
import type { TimeGrain } from "./tile-draft";

/*
 * The calculations the tile editor offers: Core's query calculations
 * (RFC 0026) in plain words. Each choice writes the entry chat writes for the
 * same ask (`QUERY_PATTERNS` in `lib/analyses/query-patterns.ts`); the
 * editor never writes an entry Core's envelope would refuse for its shape.
 */

/** A calculation as the editor offers it. */
export type CalculationChoice =
  "trailing" | "toDate" | "cumulative" | "previous" | "change" | "share" | "rank" | "ratio";

/** The formula operators "Ratio or difference of two measures" offers. */
export const PAIR_OPS = ["divide", "subtract", "percentChange"] as const;
export type PairOp = (typeof PAIR_OPS)[number];

export const CALCULATION_CHOICES: readonly {
  readonly choice: CalculationChoice;
  readonly label: string;
  readonly description: string;
  /** Needs a time grain (`by`), as Core's shift, window and compare do. */
  readonly timed: boolean;
  /**
   * Offered in the editor's menu. The rest stay editable on a tile that has
   * them (chat writes them), but are too niche to offer (Luke, 2026-11-30).
   */
  readonly menu: boolean;
}[] = [
  {
    choice: "change",
    label: "Change vs previous period",
    description: "The earlier value, the change and the % change",
    timed: true,
    menu: true,
  },
  {
    choice: "cumulative",
    label: "Running total",
    description: "Every period so far, added up",
    timed: true,
    menu: true,
  },
  {
    choice: "trailing",
    label: "Rolling total or average",
    description: "Each period with the ones just before it, e.g. the last 7 days",
    timed: true,
    menu: true,
  },
  {
    choice: "share",
    label: "% of total",
    description: "Each row's share of the total",
    timed: false,
    menu: true,
  },
  {
    choice: "ratio",
    label: "Ratio of two measures",
    description: "A ÷ B, A − B, or the % change from B to A",
    timed: false,
    menu: true,
  },
  {
    choice: "previous",
    label: "Previous period's value",
    description: "The value one period (or N) earlier, drawn dashed beside it",
    timed: true,
    menu: false,
  },
  {
    choice: "toDate",
    label: "Period to date",
    description: "Month to date, year to date…",
    timed: true,
    menu: false,
  },
  {
    choice: "rank",
    label: "Rank",
    description: "1 for the highest value",
    timed: false,
    menu: false,
  },
];

/** Rolling windows people use, by the tile's grain: the first is the default. */
export const ROLLING_PRESETS: Record<TimeGrain, readonly { amount: number; unit: TimeGrain }[]> = {
  minute: [{ amount: 60, unit: "minute" }],
  hour: [{ amount: 24, unit: "hour" }],
  day: [
    { amount: 7, unit: "day" },
    { amount: 30, unit: "day" },
  ],
  week: [
    { amount: 4, unit: "week" },
    { amount: 13, unit: "week" },
  ],
  month: [
    { amount: 3, unit: "month" },
    { amount: 12, unit: "month" },
  ],
  quarter: [{ amount: 4, unit: "quarter" }],
  year: [{ amount: 3, unit: "year" }],
};

/** A picked measure's aggregation or kind, by name (`CatalogMeasure`); a name it lacks is unknown. */
export type MeasureShapes = ReadonlyMap<
  string,
  { readonly aggregation?: string; readonly kind?: string; readonly overTime?: boolean }
>;

/** Aggregations Core adds up over time (`validateSemanticCalculations` in Core). */
const ACCUMULATES = new Set(["sum", "count", "min", "max"]);

/** Aggregations whose per-group values add up to the coarser group's (`isAdditive` in Core). */
const ADDITIVE = new Set(["sum", "count"]);

/** A window or shift measure, or a derived one computed from one: its value moves with time. */
const isOverTime = (shape: { readonly kind?: string; readonly overTime?: boolean }) =>
  shape.kind === "window" || shape.kind === "shift" || shape.overTime === true;

/**
 * The picked measures a choice may read, as Core's calculation checks have
 * it: a window (trailing, to date, running total) reads a base measure, and a
 * running total only one that adds up; a previous value, a change or a
 * per-group value (`nested`) reads one not over time; a share or total of
 * one over time only one that adds up (a window or shift of a sum or count),
 * which Core can't re-aggregate from source rows. A name with no known shape
 * (a filtered measure, a catalog that doesn't say) is left to Core.
 */
export function inputsFor(
  choice: CalculationChoice,
  inputs: readonly string[],
  shapes: MeasureShapes = new Map(),
): string[] {
  return inputs.filter((name) => {
    const shape = shapes.get(name);
    if (!shape) return true;
    switch (choice) {
      case "trailing":
      case "toDate":
        return shape.kind === undefined;
      case "cumulative":
        return (
          shape.kind === undefined &&
          (shape.aggregation === undefined || ACCUMULATES.has(shape.aggregation))
        );
      case "previous":
      case "change":
        return !isOverTime(shape);
      case "share":
        return (
          !isOverTime(shape) ||
          ((shape.kind === "window" || shape.kind === "shift") &&
            ADDITIVE.has(shape.aggregation ?? ""))
        );
      default:
        return true;
    }
  });
}

/** Why none of the picked measures can take a choice, when each could on its own shape. */
const NO_INPUT_REASONS: Partial<Record<CalculationChoice, string>> = {
  trailing: "Needs a measure the model aggregates directly, not one calculated from others.",
  toDate: "Needs a measure the model aggregates directly, not one calculated from others.",
  cumulative:
    "Adds up a sum, count, min or max: an average, distinct count or latest value can't be added up over time.",
  previous: "Every picked measure is already over time.",
  change: "Every picked measure is already over time.",
  share:
    "Every picked measure is over time and doesn't add up, so its total can't be worked out exactly.",
};

/*
 * Core's time rules for windows and shifts (`windowGrainErrors`,
 * `supportsShiftGrain` in @hypequery/datasets): a trailing window or a shift
 * spans whole periods of the grain, counted within one family (minutes to
 * weeks, or months to years), at most 1,000 of them; a period to date runs
 * over a coarser period than the grain; and neither mixes with a condition
 * on results. The editor offers only what fits.
 */
const FIXED_MINUTES: Partial<Record<TimeGrain, number>> = {
  minute: 1,
  hour: 60,
  day: 1440,
  week: 10080,
};
const CALENDAR_MONTHS: Partial<Record<TimeGrain, number>> = { month: 1, quarter: 3, year: 12 };
const GRAIN_ORDER: readonly TimeGrain[] = [
  "minute",
  "hour",
  "day",
  "week",
  "month",
  "quarter",
  "year",
];
/** The grains a period to date may run at, by the period. */
const TO_DATE_OVER: Record<ToDateGrain, readonly TimeGrain[]> = {
  day: ["minute", "hour"],
  week: ["minute", "hour", "day"],
  month: ["minute", "hour", "day"],
  quarter: ["minute", "hour", "day", "month"],
  year: ["minute", "hour", "day", "month", "quarter"],
};
const MAX_WINDOW_BUCKETS = 1000;

const sizeOf = (grain: TimeGrain) => FIXED_MINUTES[grain] ?? CALENDAR_MONTHS[grain]!;
const sameFamily = (a: TimeGrain, b: TimeGrain) =>
  (FIXED_MINUTES[a] !== undefined) === (FIXED_MINUTES[b] !== undefined);

/** The units a trailing window may count in at a grain: its own and coarser, in its family. */
export function windowUnits(grain: TimeGrain): TimeGrain[] {
  return GRAIN_ORDER.filter((unit) => sameFamily(unit, grain) && sizeOf(unit) >= sizeOf(grain));
}

/** The units a shift may move by: as a window's, and calendar ones at a finer grain. */
export function shiftUnits(grain: TimeGrain): TimeGrain[] {
  return FIXED_MINUTES[grain] !== undefined
    ? [...windowUnits(grain), "month", "quarter", "year"]
    : windowUnits(grain);
}

/** The periods to date a grain can run over: only coarser ones Core takes. */
export function toDateGrainsFor(grain: TimeGrain): ToDateGrain[] {
  return TO_DATE_GRAINS.filter((period) => TO_DATE_OVER[period].includes(grain));
}

/** The most of `unit` a trailing window may span at `grain`: 1,000 periods. */
export function maxWindowAmount(unit: TimeGrain, grain: TimeGrain): number {
  return Math.max(1, Math.floor((MAX_WINDOW_BUCKETS * sizeOf(grain)) / sizeOf(unit)));
}

/**
 * Calculations kept fitting a new grain: a window or shift in a unit the
 * grain can't count moves to the grain's own unit, and a period to date to
 * the nearest one the grain runs over. The tile keeps working as it changes.
 */
export function fitCalculationsToGrain(
  calculations: readonly QueryCalculation[],
  grain: TimeGrain,
): QueryCalculation[] {
  return calculations.map((entry) => {
    if ("window" in entry && "trailing" in entry.window) {
      const { amount, unit } = entry.window.trailing;
      const fits = windowUnits(grain).includes(unit as TimeGrain);
      // A unit the grain can't count becomes the grain's usual window (7 days, 4 weeks,
      // 3 months), not the same number of a bigger unit: 7 days doesn't become 7 weeks.
      const trailing = fits
        ? { amount: Math.min(amount, maxWindowAmount(unit as TimeGrain, grain)), unit }
        : { ...ROLLING_PRESETS[grain][0]! };
      return fits && trailing.amount === amount
        ? entry
        : ({ ...entry, window: { ...entry.window, trailing } } as QueryCalculation);
    }
    if ("window" in entry && "toDate" in entry.window) {
      const periods = toDateGrainsFor(grain);
      return periods.includes(entry.window.toDate as ToDateGrain) || !periods.length
        ? entry
        : ({ ...entry, window: { ...entry.window, toDate: periods[0]! } } as QueryCalculation);
    }
    if ("shift" in entry && !shiftUnits(grain).includes(entry.shift.unit as TimeGrain))
      return { ...entry, shift: { ...entry.shift, unit: grain } } as QueryCalculation;
    return entry;
  });
}

/** Whether a calculation runs over time (a window, a shift, or a change, which shifts): no condition on results can follow it. */
export const isTimeCalculation = (entry: QueryCalculation) =>
  "window" in entry || "shift" in entry || "compare" in entry;

/** Which choice an entry is, or null for one the editor shows but doesn't edit (a filter, a free-form formula). */
export function choiceOf(entry: QueryCalculation): CalculationChoice | null {
  if ("window" in entry)
    return "trailing" in entry.window
      ? "trailing"
      : "toDate" in entry.window
        ? "toDate"
        : "cumulative";
  if ("shift" in entry) return "previous";
  if ("compare" in entry) return "change";
  if ("share" in entry) return "share";
  // A total per group or per-group value (Core's `total`, `nested`) is a dataset measure
  // now (decision 0032), not something the editor makes or changes.
  if ("rank" in entry) return "rank";
  if ("formula" in entry) {
    const { op, args } = entry.formula;
    return (PAIR_OPS as readonly string[]).includes(op) &&
      args.length === 2 &&
      args.every((arg) => typeof arg === "string")
      ? "ratio"
      : null;
  }
  return null;
}

/** The columns an entry reads: a measure, or an earlier calculation's column. */
export function calculationInputs(entry: QueryCalculation): string[] {
  if ("filter" in entry) return [entry.filter.measure];
  if ("shift" in entry) return [entry.shift.measure];
  if ("window" in entry) return [entry.window.measure];
  if ("compare" in entry) return [...(entry.compare.measures ?? [])];
  if ("rank" in entry) return [entry.rank.measure];
  if ("share" in entry) return [entry.share.measure];
  if ("total" in entry) return [entry.total.measure];
  if ("nested" in entry) return [entry.nested.measure];
  const names: string[] = [];
  const walk = (node: unknown) => {
    if (typeof node === "string") names.push(node);
    else if (typeof node === "object" && node !== null && "args" in node)
      for (const arg of (node as { args: readonly unknown[] }).args) walk(arg);
  };
  walk(entry.formula);
  return names;
}

/**
 * The calculations without those reading a column no longer made (a filtered
 * measure taken away, or left without a condition), nor any later one reading
 * theirs: Core would refuse the reference. A compare keeps its other measures.
 */
export function withoutInputs(
  calculations: readonly QueryCalculation[],
  gone: Iterable<string>,
): QueryCalculation[] {
  const missing = new Set(gone);
  const kept: QueryCalculation[] = [];
  for (const entry of calculations) {
    if ("compare" in entry) {
      const measures = (entry.compare.measures ?? []).filter((name) => !missing.has(name));
      if (measures.length === (entry.compare.measures ?? []).length) kept.push(entry);
      else if (measures.length) kept.push({ ...entry, compare: { ...entry.compare, measures } });
      for (const name of entry.compare.measures ?? [])
        if (!measures.includes(name))
          for (const suffix of ["_previous", "_change", "_change_pct"])
            missing.add(`${name}${suffix}`);
      continue;
    }
    if (calculationInputs(entry).some((name) => missing.has(name))) {
      for (const column of calculationColumnNames([entry])) missing.add(column);
      continue;
    }
    kept.push(entry);
  }
  return kept;
}

/** A trailing window's default length at each grain: a week of days, a quarter of months. */
const TRAILING: Record<TimeGrain, { readonly amount: number; readonly unit: TimeGrain }> = {
  minute: { amount: 60, unit: "minute" },
  hour: { amount: 24, unit: "hour" },
  day: { amount: 7, unit: "day" },
  week: { amount: 4, unit: "week" },
  month: { amount: 3, unit: "month" },
  quarter: { amount: 4, unit: "quarter" },
  year: { amount: 3, unit: "year" },
};

/** The grains a period to date runs over: Core takes any but minute. */
export const TO_DATE_GRAINS = ["day", "week", "month", "quarter", "year"] as const;
type ToDateGrain = (typeof TO_DATE_GRAINS)[number];

/** The period a "to date" runs over by default: the next calendar unit up. */
const TO_DATE: Record<TimeGrain, ToDateGrain> = {
  minute: "day",
  hour: "day",
  day: "month",
  week: "year",
  month: "year",
  quarter: "year",
  year: "year",
};

/**
 * A fresh output name from `base`, e.g. `revenue_share` or `revenue_share_2`:
 * a valid identifier (`^[A-Za-z_][A-Za-z0-9_]{0,127}$`) that no field, other
 * column or calculation of the tile has.
 */
export function calculationName(base: string, taken: Iterable<string>): string {
  const used = new Set(taken);
  let stem = base.replace(/[^A-Za-z0-9_]/g, "_").slice(0, 120);
  if (!/^[A-Za-z_]/.test(stem)) stem = `c_${stem}`.slice(0, 120);
  if (!used.has(stem)) return stem;
  for (let n = 2; ; n++) if (!used.has(`${stem}_${n}`)) return `${stem}_${n}`;
}

/** Every name a new calculation's columns must not take: fields, columns and entry names. */
export function takenNames(
  calculations: readonly QueryCalculation[],
  fields: Iterable<string>,
): string[] {
  return [
    ...fields,
    "period",
    ...calculations.map((entry) => entry.name),
    ...calculationColumnNames(calculations),
  ];
}

/** The measures a compare may still take: those no other compare has, whose columns are free. */
export function comparable(
  inputs: readonly string[],
  calculations: readonly QueryCalculation[],
  except?: string,
): string[] {
  const compared = new Set(
    calculations.flatMap((entry) =>
      "compare" in entry && entry.name !== except ? [...(entry.compare.measures ?? [])] : [],
    ),
  );
  return inputs.filter((name) => !compared.has(name));
}

/**
 * A new calculation of a choice, on the first picked measure (`inputs`), as
 * chat would write it; null when the tile can't take it yet.
 */
export function newCalculation(
  choice: CalculationChoice,
  {
    inputs,
    by,
    calculations,
    taken,
    shapes,
  }: {
    /** Picked measures (plain or filtered) a calculation may read, in order. */
    readonly inputs: readonly string[];
    readonly by: TimeGrain | null;
    readonly calculations: readonly QueryCalculation[];
    /** Names of fields and columns the tile has. */
    readonly taken: readonly string[];
    /** The picked measures' aggregations, so the choice reads one Core takes for it. */
    readonly shapes?: MeasureShapes;
  },
): QueryCalculation | null {
  const own = inputsFor(choice, inputs, shapes);
  const [first, second] = own;
  if (!first) return null;
  const used = takenNames(calculations, taken);
  const name = (base: string) => calculationName(base, used);
  const grain = by ?? "day";
  if (CALCULATION_CHOICES.find((entry) => entry.choice === choice)?.timed && !by) return null;
  switch (choice) {
    case "trailing":
      return {
        name: name(`${first}_trailing`),
        window: { measure: first, trailing: { ...TRAILING[grain] } },
      };
    case "toDate": {
      const periods = toDateGrainsFor(grain);
      const period = periods.includes(TO_DATE[grain]) ? TO_DATE[grain] : periods[0];
      if (!period) return null;
      return { name: name(`${first}_to_date`), window: { measure: first, toDate: period } };
    }
    case "cumulative":
      return {
        name: name(`${first}_running_total`),
        window: { measure: first, cumulative: true },
      };
    case "previous":
      return { name: name(`${first}_prior`), shift: { measure: first, amount: 1, unit: grain } };
    case "change": {
      const measure = comparable(own, calculations).find(
        (input) => !["_previous", "_change", "_change_pct"].some((s) => used.includes(input + s)),
      );
      if (!measure) return null;
      return { name: name("vs_previous"), compare: { to: "previousPeriod", measures: [measure] } };
    }
    case "share":
      return { name: name(`${first}_share`), share: { measure: first } };
    case "rank":
      return { name: name(`${first}_rank`), rank: { measure: first } };
    case "ratio":
      if (!second) return null;
      return {
        name: name(`${first}_vs_${second}`),
        formula: { op: "divide", args: [first, second] },
      };
  }
}

/** Why a choice can't be added to the tile now, or null when it can. */
export function choiceBlocked(
  choice: CalculationChoice,
  {
    inputs,
    joined = [],
    by,
    timeField,
    calculations,
    count,
    compared,
    shapes,
    conditions = 0,
    limited = false,
  }: {
    readonly inputs: readonly string[];
    /**
     * Picked measures from a related dataset, left out of `inputs`:
     * Core's calculations read only the dataset's own measures.
     */
    readonly joined?: readonly string[];
    readonly by: TimeGrain | null;
    /** The dataset has a time field, so the tile may take a grain. */
    readonly timeField: boolean;
    readonly calculations: readonly QueryCalculation[];
    /** How many calculations the query has, filtered measures included. */
    readonly count: number;
    /** The whole tile is compared already (`TileDraft.compare`). */
    readonly compared: boolean;
    /** The picked measures' aggregations: a choice none of them can take is held back. */
    readonly shapes?: MeasureShapes;
    /** How many conditions on results the tile has, which time calculations can't follow. */
    readonly conditions?: number;
    /** The tile caps its rows: Core needs every period of a time calculation's series. */
    readonly limited?: boolean;
  },
): string | null {
  const meta = CALCULATION_CHOICES.find((entry) => entry.choice === choice)!;
  if (count >= MAX_CALCULATIONS) return `A tile takes at most ${MAX_CALCULATIONS} calculations.`;
  if (meta.timed && !by)
    return timeField
      ? "Needs a time grain: pick one under “over”."
      : "Needs a time grain, and this dataset has no time field.";
  if (choice === "toDate" && by && !toDateGrainsFor(by).length)
    return by === "year"
      ? "Needs a finer grain than year: pick day, month or quarter under “over”."
      : "Needs a grain of minute, hour, day, month or quarter under “over”.";
  if (meta.timed && conditions > 0)
    return "Can't be combined with a condition on results: remove the condition first.";
  if (meta.timed && limited)
    return "Can't be combined with a row limit: clear Limit under More options first.";
  if (!inputs.length)
    return joined.length
      ? "Measures from a related dataset can't be calculated on: pick one of this dataset's own."
      : "Pick a measure first.";
  if (choice === "ratio" && inputs.length < 2)
    return joined.length
      ? "Pick two of this dataset's own measures: one from a related dataset can't be calculated on."
      : "Pick two measures first.";
  const own = inputsFor(choice, inputs, shapes);
  if (!own.length) return NO_INPUT_REASONS[choice] ?? null;
  if ((choice === "change" || choice === "previous") && compared)
    return "The tile is compared already: set Compare to None in a measure's options first.";
  if (choice === "change" && !comparable(own, calculations).length)
    return "Every measure is compared already.";
  return null;
}

/** A query holds at most this many calculations (`tileQuerySchema`). */
export const MAX_CALCULATIONS = 20;

import type { QueryCalculation } from "../lib/calculations";
import {
  measureOptionsOf,
  type CompareTo,
  type MeasureOptions,
  type ShowAs,
} from "../lib/drawn-values";
import {
  choiceBlocked,
  newCalculation,
  type CalculationChoice,
  type MeasureShapes,
} from "./calculation-draft";
import type { TimeGrain } from "./tile-draft";

export {
  drawnValues,
  measureOptionsOf,
  ownedCalculations,
  type CompareTo,
  type MeasureOptions,
  type ShowAs,
} from "../lib/drawn-values";

/*
 * Calculations as a measure's own options. A measure shows as its
 * value, a running total, a rolling window or its share of the total, and it
 * may be compared with the previous period or year. A per-group value is a
 * dataset measure (decision 0032), not an option here. Each option
 * is one of Core's query calculations reading the measure, so the query is
 * the same one chat writes and a tile chat made opens with its options set.
 * Core reads each of them from the measure itself, never from another's
 * column, so a measure takes one at a time.
 */

export const SHOW_AS: readonly { readonly value: ShowAs; readonly label: string }[] = [
  { value: "value", label: "Value" },
  { value: "running", label: "Running" },
  { value: "rolling", label: "Rolling" },
  { value: "share", label: "% of total" },
];

/** What each way of showing a measure writes. */
const SHOW_AS_CHOICE: Record<Exclude<ShowAs, "value">, CalculationChoice> = {
  running: "cumulative",
  rolling: "trailing",
  share: "share",
};

/** What a new option needs to know about the tile, as `newCalculation` and `choiceBlocked` do. */
export type OptionContext = {
  readonly calculations: readonly QueryCalculation[];
  readonly by: TimeGrain | null;
  readonly timeField: boolean;
  /** Names fields and columns of the tile have, which a new column must not take. */
  readonly taken: readonly string[];
  readonly shapes?: MeasureShapes;
  /** How many calculations the query holds, filtered measures included. */
  readonly count: number;
  /** The whole tile is compared already (`TileDraft.compare`). */
  readonly compared: boolean;
  readonly conditions: number;
  readonly limited: boolean;
  /** The measure comes from a related dataset, which no calculation may read. */
  readonly joined: boolean;
};

const blocked = (choice: CalculationChoice, column: string, context: OptionContext) =>
  choiceBlocked(choice, {
    ...context,
    inputs: context.joined ? [] : [column],
    joined: context.joined ? [column] : [],
  });

/** Why each option can't be set now, by the option; an option it has already is never blocked. */
export function optionReasons(
  column: string,
  context: OptionContext,
): {
  readonly showAs: Partial<Record<ShowAs, string>>;
  readonly compare: string | null;
} {
  const options = measureOptionsOf(context.calculations, column);
  const one = (others: readonly (string | null)[]) => others.find(Boolean) ?? null;
  const showAs: Partial<Record<ShowAs, string>> = {};
  for (const { value } of SHOW_AS) {
    if (value === "value" || value === options.showAs) continue;
    const reason = one([
      options.compare || context.compared ? "Set Compare to None first." : null,
      // Swapping one way of showing it for another frees a calculation.
      blocked(SHOW_AS_CHOICE[value], column, {
        ...context,
        count: context.count - (options.shown ? 1 : 0),
      }),
    ]);
    if (reason) showAs[value] = reason;
  }
  return {
    showAs,
    compare: options.compare
      ? null
      : one([
          options.showAs !== "value" ? "Set Show as to Value first." : null,
          blocked("change", column, context),
        ]),
  };
}

/** The tile's columns and entry names, which a new calculation's name must not take. */
const takenBy = (context: OptionContext) => [
  ...context.taken,
  ...context.calculations.map((entry) => entry.name),
];

/** The calculations with a measure shown another way; Value takes its calculation away. */
export function withShowAs(
  column: string,
  showAs: ShowAs,
  context: OptionContext,
): QueryCalculation[] {
  const { shown } = measureOptionsOf(context.calculations, column);
  const rest = context.calculations.filter((entry) => entry !== shown);
  if (showAs === "value") return rest;
  const entry = newCalculation(SHOW_AS_CHOICE[showAs], {
    inputs: [column],
    by: context.by,
    calculations: rest,
    taken: takenBy({ ...context, calculations: rest }),
    ...(context.shapes ? { shapes: context.shapes } : {}),
  });
  if (!entry) return [...context.calculations];
  // In the place of the one it replaces, so later calculations reading it still follow it.
  const at = shown ? context.calculations.indexOf(shown) : rest.length;
  return [...rest.slice(0, at), entry, ...rest.slice(at)];
}

/** The calculations with a measure compared with an earlier period, or not compared. */
export function withCompare(
  column: string,
  to: CompareTo | null,
  context: OptionContext,
): QueryCalculation[] {
  const { compared } = measureOptionsOf(context.calculations, column);
  // Out of any comparison it's in; one comparing other measures keeps them.
  const rest = context.calculations.flatMap((entry): QueryCalculation[] => {
    if (entry !== compared || !("compare" in entry)) return [entry];
    const measures = (entry.compare.measures ?? []).filter((name) => name !== column);
    return measures.length ? [{ ...entry, compare: { ...entry.compare, measures } }] : [];
  });
  if (!to) return rest;
  // A measure compared alone keeps its comparison's place and name.
  if (compared && "compare" in compared && (compared.compare.measures ?? []).length === 1)
    return context.calculations.map((entry) =>
      entry === compared ? { ...compared, compare: { ...compared.compare, to } } : entry,
    );
  const name = newCalculation("change", {
    inputs: [column],
    by: context.by,
    calculations: rest,
    taken: takenBy({ ...context, calculations: rest }),
    ...(context.shapes ? { shapes: context.shapes } : {}),
  })?.name;
  if (!name) return [...context.calculations];
  return [...rest, { name, compare: { to, measures: [column] } }];
}

const UNIT_WORD: Record<string, string> = {
  minute: "minute",
  hour: "hour",
  day: "day",
  week: "week",
  month: "month",
  quarter: "quarter",
  year: "year",
};

/** What a measure's chip adds after its name, e.g. "running total", or null for its plain value. */
export function optionSummary(options: MeasureOptions, by: TimeGrain | null): string | null {
  const parts: string[] = [];
  const shown = options.shown;
  if (shown && "window" in shown && "trailing" in shown.window)
    parts.push(
      `${shown.window.trailing.amount}-${UNIT_WORD[shown.window.trailing.unit] ?? shown.window.trailing.unit} rolling`,
    );
  else if (options.showAs === "running") parts.push("running total");
  else if (options.showAs === "share") parts.push("% of total");
  if (options.compare)
    parts.push(
      options.compare === "previousYear"
        ? "vs previous year"
        : by
          ? `vs previous ${UNIT_WORD[by] ?? by}`
          : "vs previous period",
    );
  return parts.length ? parts.join(", ") : null;
}

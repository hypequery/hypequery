import { calculationColumns, type QueryCalculation } from "./calculations";

/*
 * Which value columns a dashboard tile draws. A measure's calculations
 * are its options: shown another way (a running total, a rolling window, its
 * share), or compared with an earlier period. A
 * tile draws each measure as its options show it, its earlier value beside it
 * when compared, then the columns of calculations no option holds. The tile
 * editor and the assistant's dashboard edits draw tiles alike from it.
 */

/** How a measure's value shows. */
export type ShowAs = "value" | "running" | "rolling" | "share";

export type CompareTo = "previousPeriod" | "previousYear";

/** A measure's options, as the query's calculations hold them. */
export type MeasureOptions = {
  readonly showAs: ShowAs;
  /** The calculation that shows it other than as its value. */
  readonly shown: QueryCalculation | null;
  readonly compare: CompareTo | null;
  /** The comparison it's part of, which may compare other measures too (chat writes those). */
  readonly compared: QueryCalculation | null;
};

const showAsOf = (entry: QueryCalculation, column: string): ShowAs | null => {
  if ("window" in entry && entry.window.measure === column) {
    if ("cumulative" in entry.window) return "running";
    if ("trailing" in entry.window) return "rolling";
    return null;
  }
  if ("share" in entry && entry.share.measure === column) return "share";
  return null;
};

/** A measure's options: the first calculation of each kind that reads it. */
export function measureOptionsOf(
  calculations: readonly QueryCalculation[],
  column: string,
): MeasureOptions {
  const shown = calculations.find((entry) => showAsOf(entry, column) !== null) ?? null;
  const compared =
    calculations.find(
      (entry) => "compare" in entry && (entry.compare.measures ?? []).includes(column),
    ) ?? null;
  return {
    showAs: shown ? showAsOf(shown, column)! : "value",
    shown,
    compare: compared && "compare" in compared ? (compared.compare.to as CompareTo) : null,
    compared,
  };
}

/**
 * The calculations some measure's options hold: the rest (ratios, ranks,
 * periods to date, earlier values, per-group values and totals per group,
 * which become dataset measures (decision 0032), and a second option of one
 * kind on a measure) show as chips of their own.
 */
export function ownedCalculations(
  calculations: readonly QueryCalculation[],
  columns: readonly string[],
): Set<string> {
  const owned = new Set<string>();
  for (const column of columns) {
    const options = measureOptionsOf(calculations, column);
    if (options.shown) owned.add(options.shown.name);
    // A comparison is a measure's option only when every measure it compares is picked.
    if (
      options.compared &&
      "compare" in options.compared &&
      (options.compared.compare.measures ?? []).every((name) => columns.includes(name))
    )
      owned.add(options.compared.name);
  }
  return owned;
}

/**
 * The value columns a tile draws, in order: each measure as its options
 * show it (a running total in its place, not beside it), its earlier value
 * after it when compared, then the columns of calculations no option holds
 * (not a rank, nor a comparison's change columns, as the chart rules have it).
 */
export function drawnValues(
  columns: readonly string[],
  calculations: readonly QueryCalculation[],
): string[] {
  const drawn: string[] = [];
  const owned = ownedCalculations(calculations, columns);
  for (const column of columns) {
    const options = measureOptionsOf(calculations, column);
    const replacing = options.shown;
    drawn.push(replacing && owned.has(replacing.name) ? replacing.name : column);
    if (options.compared && owned.has(options.compared.name)) drawn.push(`${column}_previous`);
  }
  for (const column of calculationColumns(calculations)) {
    if (owned.has(column.calculation)) continue;
    if (column.kind === "rank" || column.kind === "filter") continue;
    if (column.name.endsWith("_change") && column.kind === "formula" && column.measure) continue;
    drawn.push(column.name);
  }
  return [...new Set(drawn)];
}

import type {
  ProtocolCalculationColumn,
  ProtocolIdentifier,
  ProtocolLimitBy,
  ProtocolOtherBucket,
  ProtocolQualifiedIdentifier,
  ProtocolQueryCalculation,
} from "@hypequery/protocol";
import { NESTED_READS, describeFilter } from "../../describe-query";

/**
 * A protocol shape as JSON carries it: Core brands validated names
 * (`ProtocolIdentifier`), but a stored or model-written query holds plain
 * strings until Core's validator has read it. Literal unions stay as they are.
 */
export type Wire<T> = T extends ProtocolIdentifier | ProtocolQualifiedIdentifier
  ? string
  : T extends string | number | boolean | null | undefined
    ? T
    : T extends readonly (infer Item)[]
      ? readonly Wire<Item>[]
      : { readonly [Key in keyof T]: Wire<T[Key]> };

/** RFC 0026 calculation entries, `limitBy` and `other`, in a tile query. */
export type QueryCalculation = Wire<ProtocolQueryCalculation>;
export type QueryLimitBy = Wire<ProtocolLimitBy>;
export type QueryOtherBucket = Wire<ProtocolOtherBucket>;
export type QueryFormulaArgument = Wire<
  Extract<ProtocolQueryCalculation, { readonly formula: unknown }>["formula"]["args"][number]
>;

/**
 * The result columns RFC 0026 calculations add, decided from the query alone,
 * in the order Core returns them (after the selected measures). Mirrors
 * `calculationColumns` in `@hypequery/datasets`, so a card, a chart and an
 * export know a calculation's columns before any row arrives, and read the
 * same names `meta.calculations` reports. One addition: a compare's change
 * columns name their measure too, so they can read in its format.
 */
export type CalculationColumn = Wire<Omit<ProtocolCalculationColumn, "type">>;

/** Every column the calculations add, in output order. */
export function calculationColumns(
  calculations: readonly QueryCalculation[] | undefined,
): CalculationColumn[] {
  const columns: CalculationColumn[] = [];
  for (const entry of calculations ?? []) {
    const calculation = entry.name;
    if ("filter" in entry)
      columns.push({
        name: entry.name,
        kind: "filter",
        calculation,
        measure: entry.filter.measure,
      });
    else if ("shift" in entry)
      columns.push({ name: entry.name, kind: "shift", calculation, measure: entry.shift.measure });
    else if ("window" in entry)
      columns.push({
        name: entry.name,
        kind: "window",
        calculation,
        measure: entry.window.measure,
      });
    else if ("formula" in entry)
      columns.push({
        name: entry.name,
        kind: "formula",
        calculation,
        ...(entry.formula.op === "percentChange" ? { format: "ratio" as const } : {}),
      });
    else if ("compare" in entry)
      for (const measure of entry.compare.measures ?? [])
        columns.push(
          { name: `${measure}_previous`, kind: "shift", calculation, measure },
          { name: `${measure}_change`, kind: "formula", calculation, measure },
          { name: `${measure}_change_pct`, kind: "formula", calculation, measure, format: "ratio" },
        );
    else if ("rank" in entry)
      columns.push({ name: entry.name, kind: "rank", calculation, measure: entry.rank.measure });
    else if ("share" in entry)
      columns.push({
        name: entry.name,
        kind: "share",
        calculation,
        measure: entry.share.measure,
        format: "ratio",
      });
    else if ("total" in entry)
      columns.push({ name: entry.name, kind: "total", calculation, measure: entry.total.measure });
    else if ("nested" in entry)
      columns.push({
        name: entry.name,
        kind: "nested",
        calculation,
        measure: entry.nested.measure,
      });
  }
  return columns;
}

/**
 * The calculations that still hold for a query's selection, as Core's
 * envelope reads them (`validateQueryCalculations`): shift, window and
 * compare need `by`; compare, formula, rank, share and total read selected
 * measures or earlier outputs; rank, share and total partition by selected
 * dimensions (and `period` with `by`). A nested calculation (RFC 0032) may
 * read any published measure, selected or not, or an earlier filter or
 * formula, and its grain names dimensions the query needn't select, so it
 * holds unless it reads an output no longer made. A compare keeps the
 * measures it still has; an entry that no longer holds is dropped, and so is
 * any later one reading it. Used where a selection changes under kept
 * calculations (the tile editor), so a save isn't refused for a measure or
 * grain the user took away.
 */
export function heldCalculations(
  calculations: readonly QueryCalculation[] | undefined,
  query: {
    readonly measures?: readonly string[] | undefined;
    readonly dimensions?: readonly string[] | undefined;
    readonly by?: string | null | undefined;
    /** Selected only to feed a formula (a ratio of measures not picked): nothing else reads them. */
    readonly formulaOnly?: readonly string[];
  },
): QueryCalculation[] {
  const formulaOnly = new Set(query.formulaOnly ?? []);
  const selected = new Set((query.measures ?? []).filter((name) => !formulaOnly.has(name)));
  const timed = query.by !== undefined && query.by !== null;
  const partitionable = new Set([...(query.dimensions ?? []), ...(timed ? ["period"] : [])]);
  const outputs = new Set<string>();
  /** Columns of entries dropped here, which a later entry can no longer read. */
  const dropped = new Set<string>();
  /** Earlier filter and formula outputs: the only outputs a nested calculation reads. */
  const nestable = new Set<string>();
  const reads = (name: string) => selected.has(name) || outputs.has(name);
  const formulaHolds = (node: unknown): boolean =>
    typeof node === "string"
      ? reads(node) || formulaOnly.has(node)
      : typeof node === "number" ||
        (typeof node === "object" &&
          node !== null &&
          Array.isArray((node as { args?: unknown }).args) &&
          (node as { args: unknown[] }).args.every(formulaHolds));
  const partition = (names: readonly string[] | undefined) =>
    names === undefined ? undefined : names.filter((name) => partitionable.has(name));
  const held: QueryCalculation[] = [];
  for (const entry of calculations ?? []) {
    let kept: QueryCalculation | null = entry;
    if ("shift" in entry || "window" in entry) kept = timed ? entry : null;
    else if ("formula" in entry) kept = formulaHolds(entry.formula) ? entry : null;
    else if ("compare" in entry) {
      const measures = (entry.compare.measures ?? []).filter(reads);
      kept =
        timed && measures.length ? { ...entry, compare: { ...entry.compare, measures } } : null;
    } else if ("rank" in entry) {
      const within = partition(entry.rank.within);
      kept = reads(entry.rank.measure)
        ? { ...entry, rank: { ...entry.rank, ...(within ? { within } : {}) } }
        : null;
    } else if ("share" in entry) {
      const of = partition(entry.share.of);
      kept = reads(entry.share.measure)
        ? { ...entry, share: { ...entry.share, ...(of ? { of } : {}) } }
        : null;
    } else if ("total" in entry) {
      const of = partition(entry.total.of);
      kept = reads(entry.total.measure)
        ? { ...entry, total: { ...entry.total, ...(of ? { of } : {}) } }
        : null;
    } else if ("nested" in entry) {
      const measure = entry.nested.measure;
      kept =
        dropped.has(measure) || (outputs.has(measure) && !nestable.has(measure)) ? null : entry;
    }
    if (!kept) {
      for (const column of calculationColumns([entry])) dropped.add(column.name);
      continue;
    }
    held.push(kept);
    for (const column of calculationColumns([kept])) outputs.add(column.name);
    if ("filter" in kept || "formula" in kept) nestable.add(kept.name);
  }
  return held;
}

/** The column names the calculations add. */
export const calculationColumnNames = (calculations: readonly QueryCalculation[] | undefined) =>
  calculationColumns(calculations).map((column) => column.name);

/** A comparison a chart can draw: with the previous period, or the same period a year before. */
export type ChartCompare = "previous-period" | "previous-year";

/** A calculation column holding an earlier period's value of a measure. */
export type PreviousOfMeasure = {
  readonly column: string;
  /** The measure it is the earlier value of. */
  readonly of: string;
  /** How the period reads: "previous month", "previous year", "3 months earlier". */
  readonly period: string;
  /** The chart comparisons it draws. */
  readonly compares: readonly ChartCompare[];
};

type Interval = { readonly amount: number; readonly unit: string };

/** Whether an interval is a year: 1 year, 4 quarters or 12 months. */
const isYear = ({ amount, unit }: Interval) =>
  (unit === "year" && amount === 1) ||
  (unit === "quarter" && amount === 4) ||
  (unit === "month" && amount === 12);

/**
 * The columns of a query's shift and compare calculations that hold a
 * measure's earlier value, with the comparisons each one draws: a compare's
 * `<m>_previous`, and a shift back by one period of `by` (previous period)
 * or by a year (previous year). A shift forward is not an earlier value.
 */
export function previousColumns(query: {
  readonly by?: string | undefined;
  readonly calculations?: readonly QueryCalculation[] | undefined;
}): PreviousOfMeasure[] {
  const by = query.by;
  const found: PreviousOfMeasure[] = [];
  for (const entry of query.calculations ?? []) {
    if ("compare" in entry) {
      const year = entry.compare.to === "previousYear";
      const compares: ChartCompare[] = year
        ? ["previous-year"]
        : by === "year"
          ? ["previous-period", "previous-year"]
          : ["previous-period"];
      for (const measure of entry.compare.measures ?? [])
        found.push({
          column: `${measure}_previous`,
          of: measure,
          period: year ? "previous year" : `previous ${by ?? "period"}`,
          compares,
        });
    } else if ("shift" in entry) {
      const { measure, amount, unit } = entry.shift;
      if (!(amount > 0)) continue;
      const compares: ChartCompare[] = [
        ...(amount === 1 && unit === by ? (["previous-period"] as const) : []),
        ...(isYear({ amount, unit }) ? (["previous-year"] as const) : []),
      ];
      found.push({
        column: entry.name,
        of: measure,
        period: isYear({ amount, unit })
          ? "previous year"
          : amount === 1
            ? `previous ${unit}`
            : `${amount} ${unit}s earlier`,
        compares,
      });
    }
  }
  return found;
}

/** The columns a comparison draws as each measure's earlier value: none when the query has no calculation for it. */
export const compareColumns = (
  query: Parameters<typeof previousColumns>[0],
  compare: ChartCompare,
): PreviousOfMeasure[] =>
  previousColumns(query).filter((column) => column.compares.includes(compare));

/** How a ratio or difference of two columns reads, by its formula's operator. */
const FORMULA_READS: Partial<Record<string, (left: string, right: string) => string>> = {
  divide: (left, right) => `${left} / ${right}`,
  subtract: (left, right) => `${left} − ${right}`,
  percentChange: (left, right) => `${left} vs ${right} (% change)`,
};

/**
 * How calculation columns read, from their measures' labels: "Revenue
 * (previous month)", "Revenue % change", "Revenue (7-day trailing)", a
 * ratio or difference of two columns "Revenue / Orders", "Units
 * (total per Product)" or "Units (grand total)", and "Units: average per
 * Product". Other formulas read as their author named them.
 */
export function calculationLabels(
  query: Parameters<typeof previousColumns>[0],
  labels: Readonly<Record<string, string>> | ((name: string) => string),
): Record<string, string> {
  const label =
    typeof labels === "function" ? labels : (measure: string) => labels[measure] ?? measure;
  const named: Record<string, string> = {};
  for (const column of previousColumns(query))
    named[column.column] = `${label(column.of)} (${column.period})`;
  for (const entry of query.calculations ?? []) {
    if ("compare" in entry)
      for (const measure of entry.compare.measures ?? []) {
        named[`${measure}_change`] = `${label(measure)} change`;
        named[`${measure}_change_pct`] = `${label(measure)} % change`;
      }
    else if ("window" in entry) {
      const window = entry.window;
      const how =
        "trailing" in window
          ? `${window.trailing.amount}-${window.trailing.unit} rolling`
          : "toDate" in window
            ? `${window.toDate} to date`
            : "running total";
      named[entry.name] = `${label(window.measure)} (${how})`;
    } else if ("formula" in entry) {
      const [left, right, ...rest] = entry.formula.args;
      const reads = FORMULA_READS[entry.formula.op];
      if (reads && typeof left === "string" && typeof right === "string" && !rest.length)
        named[entry.name] = reads(label(left), label(right));
    } else if ("share" in entry) named[entry.name] = `${label(entry.share.measure)} share`;
    else if ("rank" in entry) named[entry.name] = `${label(entry.rank.measure)} rank`;
    else if ("total" in entry) {
      const of = (entry.total.of ?? []).map((name) =>
        name === "period" ? (query.by ?? label(name)) : label(name),
      );
      named[entry.name] =
        `${label(entry.total.measure)} (${of.length ? `total per ${of.join(", ")}` : "grand total"})`;
    } else if ("nested" in entry)
      named[entry.name] =
        `${label(entry.nested.measure)}: ${NESTED_READS[entry.nested.then]} per ${entry.nested.grain.map(label).join(", ")}`;
    else if ("filter" in entry)
      // A filtered measure reads with its conditions: "Active accounts (plan is “pro”)".
      named[entry.name] =
        `${label(entry.filter.measure)} (${entry.filter.where.map((where) => describeFilter(where, label)).join(", ")})`;
  }
  return named;
}

/** Columns that hold a change, read with a sign: a compare's change and % change, and percentChange formulas. */
export function changeColumns(calculations: readonly QueryCalculation[] | undefined): Set<string> {
  const changes = new Set<string>();
  for (const entry of calculations ?? []) {
    if ("compare" in entry)
      for (const measure of entry.compare.measures ?? [])
        changes.add(`${measure}_change`).add(`${measure}_change_pct`);
    else if ("formula" in entry && entry.formula.op === "percentChange") changes.add(entry.name);
  }
  return changes;
}

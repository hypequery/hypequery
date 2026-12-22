/**
 * How a merge measure reads: it combines aggregate states stored by a
 * materialized view, so say what it counts, not "merge". Pure, so the Data
 * Model table, the draft editor and review agree.
 */

/** Families of ClickHouse state functions, by the prefix every variant shares. */
const FAMILIES: readonly (readonly [prefix: string, label: string])[] = [
  ["uniq", "Unique count"],
  ["count", "Count"],
  ["sum", "Sum"],
  ["avg", "Average"],
  ["min", "Min"],
  ["max", "Max"],
  ["argMax", "Arg max"],
  ["argMin", "Arg min"],
  ["quantile", "Percentile"],
];

const familyOf = (stateFunction: string | undefined) =>
  stateFunction
    ? FAMILIES.filter(([prefix]) => stateFunction.startsWith(prefix)).sort(
        (a, b) => b[0].length - a[0].length,
      )[0]
    : undefined;

/** The measure's type, e.g. `uniq` → "Unique count (merged)". */
export function mergeTypeLabel(stateFunction: string | undefined): string {
  const family = familyOf(stateFunction);
  if (family) return `${family[1]} (merged)`;
  return stateFunction ? `Merged ${stateFunction}` : "Merged";
}

/** The SQL it runs over the stored states, e.g. `uniqMerge(users)`. */
export function mergeDefinition(field: string, stateFunction: string | undefined): string {
  return `${stateFunction ?? ""}${stateFunction ? "Merge" : "merge"}(${field})`;
}

/** Why the numbers stay right when the stored states are combined. */
export function mergeNote(stateFunction: string | undefined): string {
  return familyOf(stateFunction)?.[0] === "uniq"
    ? "Combines stored states, so a longer period counts each value once."
    : "Combines stored states, so totals over longer periods stay correct.";
}

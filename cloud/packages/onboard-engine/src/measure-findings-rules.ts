import type { DiscoveredSchema, DiscoveredTable } from "./introspection";
import { nameParts } from "./name-parts";
import {
  spoken,
  type MeasureFinding,
  type ParentLink,
  type ScaleSplit,
} from "./measure-finding-types";
import { baseType, enumValues, mapOf } from "./measure-findings-sql";

// The rules and copy of the measure findings; measure-findings.ts runs the queries.
type Group = { key: string; min: number; max: number; rows: number };
export type SplitRef = { split: ScaleSplit; groups: Group[] };

// Columns named like this usually decide what kind of number a row holds.
const KIND_PARTS = new Set(["type", "kind", "scale", "source", "method", "format", "mode"]);
/** 4%, 0.1%, or "under 0.1%" for a handful of rows. */
export function share(part: number, whole: number) {
  const percent = whole ? (part / whole) * 100 : 0;
  if (percent >= 1) return `${Math.round(percent)}%`;
  return percent >= 0.1 ? `${Math.round(percent * 10) / 10}%` : "under 0.1%";
}
const range = ([min, max]: readonly [number, number]) => `${min}–${max}`;
const where = (split: ScaleSplit) => `${split.table}.${split.column}`;

/** The tops of rating scales: 1–5, 1–7, 0–10, 0–100. */
export const SCALE_MAXES = [5, 7, 10, 100] as const;
/** A range that is a whole rating scale: starts at 0 or 1 and tops out at a scale's top. */
export const onScale = (min: number, max: number) =>
  (min === 0 || min === 1) && (SCALE_MAXES as readonly number[]).includes(max);
const solidOf = (groups: readonly Group[], rows: number) =>
  groups.filter((group) => group.key !== "" && group.rows >= Math.max(5, rows * 0.01));

/**
 * Distinct scales among a split's groups: every group with enough rows is a
 * whole rating scale (a 0–10 and a 1–5 group), not value buckets of one scale
 * (detractors 0–6, promoters 9–10) or counts that differ by group (0–97, 0–21).
 */
export function scalesOf(groups: readonly Group[], rows: number) {
  const solid = solidOf(groups, rows);
  if (solid.some((group) => !onScale(group.min, group.max))) return [];
  const maxes = solid.map((group) => group.max);
  if (solid.length < 2 || Math.max(...maxes) < 1.5 * Math.min(...maxes)) return [];
  const ranges = new Map(solid.map((group) => [`${group.min}:${group.max}`, group]));
  return [...ranges.values()]
    .sort((a, b) => b.max - a.max || a.min - b.min)
    .map((group) => [group.min, group.max] as const);
}

export function rankSplit(ref: SplitRef) {
  const named = nameParts(ref.split.column).some((part) => KIND_PARTS.has(part));
  return [Number(named), Number(Boolean(ref.split.via)), -ref.groups.length] as const;
}
export const better = (a: SplitRef, b: SplitRef) => {
  const [x, y] = [rankSplit(a), rankSplit(b)];
  return x[0] - y[0] || x[1] - y[1] || x[2] - y[2];
};

/** The key separating each split's value in a cross-split group (see `crossScaleSql`). */
export const CROSS_SEPARATOR = "\x1f";

/**
 * How well one split separates the scales, from groups keyed by every
 * candidate split's value together: the share of rows in its groups whose
 * finer cells all fall on one scale. `projects.source` groups that hold both
 * 0–10 and 1–5 cells score lower than `score_type`, whose groups each hold one.
 */
export function separation(cells: readonly Group[], position: number, rows: number) {
  const scale = (max: number) => SCALE_MAXES.find((top) => max <= top) ?? Infinity;
  const byValue = new Map<string, Group[]>();
  for (const cell of solidOf(cells, rows)) {
    const value = cell.key.split(CROSS_SEPARATOR)[position] ?? "";
    if (value !== "") byValue.set(value, [...(byValue.get(value) ?? []), cell]);
  }
  let pure = 0;
  let total = 0;
  for (const group of byValue.values()) {
    const count = group.reduce((sum, cell) => sum + cell.rows, 0);
    total += count;
    if (new Set(group.map((cell) => scale(cell.max))).size === 1) pure += count;
  }
  return total ? pure / total : 0;
}

export function groupsOf(row: Record<string, unknown>, i: number): Group[] {
  const [mn, mx, n] = [mapOf(row[`mn${i}`]), mapOf(row[`mx${i}`]), mapOf(row[`n${i}`])];
  return [...n.entries()].map(([key, rows]) => ({
    key,
    rows,
    min: mn.get(key) ?? 0,
    max: mx.get(key) ?? 0,
  }));
}

export function mixedScaleFinding(
  table: string,
  column: string,
  best: SplitRef,
  ranges: readonly (readonly [number, number])[],
): MeasureFinding {
  const listed = ranges.slice(0, 3).map(range);
  const scales = `${listed.slice(0, -1).join(", ")} and ${listed.at(-1)}`;
  return {
    id: `mixed-scale:${table}.${column}`,
    table,
    column,
    kind: "mixed-scale",
    evidence: "sample",
    finding: `\`${column}\` mixes ${scales} scales (${where(best.split)}).`,
    question: `\`${column}\` holds ${scales} scales depending on ${where(best.split)}. How should its averages and totals read?`,
    proposedDefault: `Separate measure per ${spoken(best.split.column)}`,
    effect: `An average or total across ${scales} scales isn't a meaningful number.`,
    askBeforeDraft: true,
    detail: { kind: "mixed-scale", column, split: best.split, ranges },
  };
}

export function namedKindFinding(
  table: string,
  column: string,
  split: ScaleSplit,
  kinds: string[],
): MeasureFinding {
  const which = split.values ? ` (${kinds.join(", ")})` : "";
  return {
    id: `mixed-scale:${table}.${column}`,
    table,
    column,
    kind: "mixed-scale",
    evidence: "sample",
    finding: `\`${column}\` is set for ${kinds.length} kinds of ${where(split)}${which}, so numbers built from it mix them.`,
    question: `\`${column}\` is set for ${kinds.length} kinds of ${where(split)}${which}. How should numbers built from it read?`,
    proposedDefault: `Separate measure per ${spoken(split.column)}`,
    effect: `A number counted from \`${column}\` adds these kinds together as if they were one.`,
    askBeforeDraft: true,
    detail: { kind: "mixed-scale", column, split, ranges: [], kinds: kinds.length },
  };
}

export const enumOrUndefined = (type: string) => {
  const values = enumValues(type);
  return values.length ? values : baseType(type) === "Bool" ? ["true", "false"] : undefined;
};

export function flagFinding(
  table: DiscoveredTable,
  column: string,
  rows: number,
  flagged: number,
): MeasureFinding {
  return {
    id: `flag-rows:${table.name}.${column}`,
    table: table.name,
    column,
    kind: "flag-rows",
    evidence: "sample",
    finding: `\`${column}\` marks ${share(flagged, rows)} of ${table.name} rows (${flagged.toLocaleString("en")} of ${rows.toLocaleString("en")} checked).`,
    question: `Should numbers on ${table.name} include rows marked \`${column}\`?`,
    proposedDefault: "Exclude them",
    effect: `Counts and totals on ${table.name} include these rows unless they're filtered out.`,
    askBeforeDraft: true,
    detail: { kind: "flag-rows", column, rows, flagged },
  };
}

export function childFlagFinding(
  table: DiscoveredTable,
  parent: { link: ParentLink; column: string },
  rows: number,
  flagged: number,
): MeasureFinding {
  const marked = `${parent.link.table}.${parent.column}`;
  return {
    id: `flag-rows:${table.name}<-${marked}`,
    table: table.name,
    column: parent.link.from,
    kind: "flag-rows",
    evidence: "sample",
    finding: `${share(flagged, rows)} of ${table.name} rows (${flagged.toLocaleString("en")} of ${rows.toLocaleString("en")} checked) belong to ${parent.link.table} rows marked \`${parent.column}\`.`,
    question: `${parent.link.table} rows marked \`${parent.column}\` are excluded. Should ${table.name} rows that belong to them be excluded too?`,
    proposedDefault: "Exclude them",
    effect: `Numbers on ${table.name} still count rows that belong to excluded ${marked} rows.`,
    askBeforeDraft: true,
    detail: {
      kind: "flag-rows",
      column: parent.link.from,
      rows,
      flagged,
      parent: { ...parent, table: parent.link.table },
    },
  };
}

const VERSIONED_FAMILY = /^(?:Replacing|Collapsing|VersionedCollapsing)MergeTree$/;
const familyOf = (table: DiscoveredTable) =>
  table.engineMetadata?.family ?? table.engine?.replace(/^(?:Shared|Replicated)/, "") ?? "";

/**
 * A chosen table that only materializes another chosen table: a materialized
 * view's `TO` table, or a view holding its own rows, whose source is chosen too.
 */
export function rollupFinding(
  schema: DiscoveredSchema,
  table: DiscoveredTable,
  selected: readonly string[],
): MeasureFinding | undefined {
  const own = familyOf(table) === "MaterializedView" && !table.engineMetadata?.target;
  const view = own
    ? table
    : schema.tables.find(
        (item) =>
          familyOf(item) === "MaterializedView" && item.engineMetadata?.target === table.name,
      );
  const source = schema.tables.find(
    (item) =>
      item.name === view?.engineMetadata?.source &&
      item.name !== table.name &&
      selected.includes(item.name),
  );
  if (!view || !source) return undefined;
  const versioned = VERSIONED_FAMILY.test(familyOf(source));
  const repeats = versioned
    ? `When a ${source.name} row is corrected or re-coded, ${source.name} keeps one current version, but the view adds the new version to ${table.name} as well, so ${table.name} counts that row twice.`
    : `If a ${source.name} row is ever corrected or sent again, the view adds it to ${table.name} again, so ${table.name} counts it twice.`;
  return {
    id: `rollup:${table.name}`,
    table: table.name,
    kind: "rollup",
    evidence: "metadata",
    finding: `${table.name} is filled from ${source.name} by the materialized view ${view.name}: it holds ${source.name}'s rows, added up. ${repeats}`,
    question: `${table.name} is ${source.name} added up by ${view.name}. Should numbers read ${source.name} instead?`,
    proposedDefault: `Use ${source.name} instead`,
    effect: `Numbers on ${table.name} can differ from the same numbers on ${source.name}. ${repeats}`,
    askBeforeDraft: true,
    detail: { kind: "rollup", source: source.name, view: view.name, versioned },
  };
}

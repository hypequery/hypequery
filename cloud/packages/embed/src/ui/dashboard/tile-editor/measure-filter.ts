import type { QueryCalculation } from "../lib/calculations";
import type { TileFilter } from "../lib/document";
import { withoutInputs } from "./calculation-draft";
import { measureOptionsOf } from "./measure-options";
import type { ChartLook, FilteredMeasure, TileDraft } from "./tile-draft";

/*
 * Giving a picked measure its own filter, and taking it off again. The filtered
 * measure is another column of the query, so what was set on the measure (how it
 * shows, its comparison, a sort, a condition, its look) moves to the new column.
 * That column exists only once there is a condition: until then it all stays on
 * the measure, where the sort, Top N and "having" controls can read it.
 */

const swap = (from: string, to: string) => (name: string) => (name === from ? to : name);

/** The calculations with a measure's own options reading another column; ratios keep reading the measure. */
function movedOptions(
  calculations: readonly QueryCalculation[],
  from: string,
  to: string,
): QueryCalculation[] {
  const { shown, compared } = measureOptionsOf(calculations, from);
  const named = swap(from, to);
  return calculations.map((entry): QueryCalculation => {
    if (entry !== shown && entry !== compared) return entry;
    if ("window" in entry)
      return {
        ...entry,
        window: { ...entry.window, measure: named(entry.window.measure) },
      } as QueryCalculation;
    if ("share" in entry)
      return { ...entry, share: { ...entry.share, measure: named(entry.share.measure) } };
    if ("compare" in entry)
      return {
        ...entry,
        compare: { ...entry.compare, measures: (entry.compare.measures ?? []).map(named) },
      };
    return entry;
  });
}

/** The look with what it says of one column said of another: labels, formats, lines, the right axis. */
function movedLook(look: ChartLook, from: string, to: string): ChartLook {
  const named = swap(from, to);
  return Object.fromEntries(
    Object.entries(look).map(([key, value]) => {
      if (Array.isArray(value))
        return [key, value.map((item) => (typeof item === "string" ? named(item) : item))];
      if (value && typeof value === "object" && from in value)
        return [
          key,
          Object.fromEntries(Object.entries(value).map(([name, item]) => [named(name), item])),
        ];
      return [key, value];
    }),
  ) as ChartLook;
}

function movedColumn(draft: TileDraft, from: string, to: string): TileDraft {
  const named = swap(from, to);
  return {
    ...draft,
    calculations: movedOptions(draft.calculations, from, to),
    orderBy: draft.orderBy.map((order) => ({ ...order, field: named(order.field) })),
    having: draft.having.map((condition) => ({ ...condition, measure: named(condition.measure) })),
    chart: movedLook(draft.chart, from, to),
  };
}

/** The draft with a picked measure filtered on its own, as a column called `name`. */
export function withMeasureFilter(
  draft: TileDraft,
  measure: string,
  name: string,
  where: readonly TileFilter[],
): TileDraft {
  const entry: FilteredMeasure = { name, measure, where };
  return {
    ...(where.length ? movedColumn(draft, measure, name) : draft),
    measures: draft.measures.filter((item) => item !== measure),
    // Before others filtering the same measure, so it keeps its place in the list.
    filtered: [entry, ...draft.filtered],
  };
}

/** The draft with a filtered measure's conditions changed. */
export function withFilterConditions(
  draft: TileDraft,
  name: string,
  where: readonly TileFilter[],
): TileDraft {
  const entry = draft.filtered.find((item) => item.name === name);
  if (!entry) return draft;
  const filtered = draft.filtered.map((item) => (item === entry ? { ...item, where } : item));
  const gained = !entry.where.length && where.length > 0;
  const lost = entry.where.length > 0 && !where.length;
  // Picked on its own as well, the measure keeps what is set on it.
  if (draft.measures.includes(entry.measure) || !(gained || lost)) return { ...draft, filtered };
  const moved = gained
    ? movedColumn(draft, entry.measure, name)
    : movedColumn(draft, name, entry.measure);
  return { ...moved, filtered };
}

/** The draft with a filtered measure taken out, and what was set on its column. */
export function withoutFiltered(draft: TileDraft, name: string): TileDraft {
  const entry = draft.filtered.find((item) => item.name === name);
  if (!entry) return draft;
  const filtered = draft.filtered.filter((item) => item !== entry);
  // With no condition yet, what was set is still on the measure, which goes too.
  if (!entry.where.length && !draft.measures.includes(entry.measure))
    return { ...withoutMeasure(draft, entry.measure), filtered };
  return { ...draft, filtered, calculations: withoutInputs(draft.calculations, [name]) };
}

/**
 * The column a filtered measure's options are set on: its own, or the measure
 * while it has no condition. Null where the measure is picked too, and holds them.
 */
export function optionsColumn(draft: TileDraft, entry: FilteredMeasure): string | null {
  if (entry.where.length) return entry.name;
  return draft.measures.includes(entry.measure) ? null : entry.measure;
}

/** The draft with a filtered measure plain again; gone where the plain one is picked too. */
export function withoutMeasureFilter(draft: TileDraft, name: string): TileDraft {
  const entry = draft.filtered.find((item) => item.name === name);
  if (!entry) return draft;
  const filtered = draft.filtered.filter((item) => item !== entry);
  if (draft.measures.includes(entry.measure)) return { ...draft, filtered };
  return {
    ...(entry.where.length ? movedColumn(draft, name, entry.measure) : draft),
    measures: [...draft.measures, entry.measure],
    filtered,
  };
}

/**
 * The draft with a plain measure taken out, and what its own options set: a
 * running total of a measure no longer shown would be a calculation left over.
 */
export function withoutMeasure(draft: TileDraft, measure: string): TileDraft {
  const { shown, compared } = measureOptionsOf(draft.calculations, measure);
  return {
    ...draft,
    measures: draft.measures.filter((item) => item !== measure),
    calculations: draft.calculations.flatMap((entry): QueryCalculation[] => {
      if (entry === shown) return [];
      if (entry !== compared || !("compare" in entry)) return [entry];
      const measures = (entry.compare.measures ?? []).filter((item) => item !== measure);
      return measures.length ? [{ ...entry, compare: { ...entry.compare, measures } }] : [];
    }),
  };
}

import type { QueryFilter } from "./document";
import { chipOf, filterOfChip, type FilterChip } from "./filter-value";
import { dateConditionFilter, dateConditionOf, pairDayBounds, type DateChip } from "./tile-dates";
import { sharedFilterOf, tileFilterOf } from "./tile-query";

/**
 * A tile's own filters as the Filters tab edits them: conditions
 * joined by "all of" (and) or "any of" (or), and groups of conditions joined
 * their own way, e.g. "plan is Pro, and any of: country is US, device is
 * mobile". One level of groups: a deeper and/or/not tree from chat stays as
 * it was saved, shown as text, and can only be removed.
 *
 * The query's filters stay a list Core AND-s with the dashboard's, so "any
 * of" at the top is one `or` entry; the dashboard's filters still narrow it.
 */

export type FilterJoin = "and" | "or";

/**
 * What one condition holds: a filter chip, or a date condition on a
 * timestamp filter, a relative range or fixed days.
 */
export type ConditionChip = FilterChip | DateChip;

/** Whether a condition is a date condition. */
export const isDateChip = (chip: ConditionChip): chip is DateChip => "date" in chip;

/** One condition: a chip, which may have no value yet (and then filters nothing). */
export type ConditionEntry = {
  readonly kind: "condition";
  readonly key: string;
  readonly chip: ConditionChip;
};
/** Conditions joined their own way, as one condition of the list they're in. */
export type GroupEntry = {
  readonly kind: "group";
  readonly key: string;
  readonly join: FilterJoin;
  readonly conditions: readonly ConditionEntry[];
};
/** A saved filter the chips can't show, kept as it is. */
export type FixedEntry = {
  readonly kind: "fixed";
  readonly key: string;
  readonly filter: QueryFilter;
};
export type FilterEntry = ConditionEntry | GroupEntry | FixedEntry;

export type FilterTree = { readonly join: FilterJoin; readonly entries: readonly FilterEntry[] };

let lastKey = 0;
/** A key for an entry, unique for the session: the chips' menus and React's lists use it. */
export const entryKey = () => `filter-${++lastKey}`;

/** How saved filters read as chips. */
type ReadOptions = {
  /** Whether the dataset declares the filter. */
  readonly declared: (name: string) => boolean;
  /** Whether a filter takes date conditions (the tile's own filters); none when absent. */
  readonly dated?: (name: string) => boolean;
};

/** A comparison the chips can show on a filter the dataset declares, else null. */
function chipFor(filter: QueryFilter, read: ReadOptions): ConditionChip | null {
  const date = read.dated ? dateConditionOf(filter) : null;
  if (date) return read.declared(date.filter) && read.dated!(date.filter) ? date : null;
  const shared = sharedFilterOf(filter);
  return shared && read.declared(shared.filter) ? chipOf(shared) : null;
}

function conditionFor(filter: QueryFilter, read: ReadOptions): ConditionEntry | null {
  const chip = chipFor(filter, read);
  return chip ? { kind: "condition", key: entryKey(), chip } : null;
}

/** An and/or of conditions the chips can all show, as a group; else null. */
function groupFor(filter: QueryFilter, read: ReadOptions): GroupEntry | null {
  if (filter.kind !== "logical" || filter.operator === "not") return null;
  const conditions = filter.operands.map((operand) => conditionFor(operand, read));
  if (conditions.some((entry) => entry === null)) return null;
  return {
    kind: "group",
    key: entryKey(),
    join: filter.operator,
    conditions: conditions as ConditionEntry[],
  };
}

/**
 * Saved filters as the editor shows them. One `or` whose operands are
 * conditions or groups of them opens as "any of"; otherwise the list is "all
 * of", each entry a condition, a group, or fixed text. Without `groups` (a
 * measure's own filter, which takes plain comparisons only) every entry is a
 * condition or fixed. With `dated`, a relative range or fixed days on a
 * filter it names is a date condition (`dateConditionOf`), read before a
 * group, so fixed days' `and` stays one condition.
 */
export function filterTreeOf(
  filters: readonly QueryFilter[],
  declared: (name: string) => boolean,
  options: { readonly groups: boolean; readonly dated?: (name: string) => boolean },
): FilterTree {
  const read: ReadOptions = { declared, ...(options.dated ? { dated: options.dated } : {}) };
  // Day bounds chat saved as two filters open as one fixed-days condition.
  if (options.dated) filters = pairDayBounds(filters, options.dated);
  const only = filters.length === 1 ? filters[0]! : null;
  if (options.groups && only?.kind === "logical" && only.operator === "or") {
    const entries = only.operands.map(
      (operand) => conditionFor(operand, read) ?? groupFor(operand, read),
    );
    if (entries.every((entry) => entry !== null)) return { join: "or", entries };
  }
  return {
    join: "and",
    entries: filters.map(
      (filter): FilterEntry =>
        conditionFor(filter, read) ??
        (options.groups ? groupFor(filter, read) : null) ?? {
          kind: "fixed",
          key: entryKey(),
          filter,
        },
    ),
  };
}

/** Operands joined: one stands alone, none is nothing, and/or takes two or more. */
function joined(join: FilterJoin, operands: readonly QueryFilter[]): QueryFilter[] {
  return operands.length >= 2 ? [{ kind: "logical", operator: join, operands }] : [...operands];
}

function conditionFilters(conditions: readonly ConditionEntry[]): QueryFilter[] {
  return conditions.flatMap((entry): QueryFilter[] => {
    const { chip } = entry;
    if (isDateChip(chip)) return chip.date ? [dateConditionFilter(chip.filter, chip.date)] : [];
    const filter = filterOfChip(chip);
    return filter ? [tileFilterOf(filter)] : [];
  });
}

/**
 * The query's filters for what the editor holds. Conditions with no value
 * yet are left out, and a group of one is that condition alone.
 */
export function filtersOfTree(tree: FilterTree): QueryFilter[] {
  const items = tree.entries.flatMap((entry): QueryFilter[] => {
    if (entry.kind === "fixed") return [entry.filter];
    if (entry.kind === "condition") return conditionFilters([entry]);
    return joined(entry.join, conditionFilters(entry.conditions));
  });
  return tree.join === "and" ? items : joined("or", items);
}

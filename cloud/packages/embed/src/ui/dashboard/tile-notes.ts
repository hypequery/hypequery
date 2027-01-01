import { describeSharedFilter } from "./tile-editor/tile-filters-editor";
import type { AnalysisTile } from "./lib/document";
import {
  comparesTotal,
  dateRangeLabel,
  filterKeyLabel,
  ignoresDateRange,
  sharedFilterKey,
  type DashboardFilters,
  type TileFilterPlan,
} from "./lib/tile-query";

type Label = (name: string) => string;

/** Why parts of the dashboard's view don't narrow a tile, as words for its header. */
export function tileNotes(
  tile: AnalysisTile,
  view: DashboardFilters,
  plan: TileFilterPlan,
  labelOf: Label,
  /** The tile can't run, which its own notice says. */
  broken = false,
): string[] {
  // An "any of" group reads like one filter: "Country or Language filter doesn't apply".
  const named = (keys: readonly string[]) => keys.map((key) => filterKeyLabel(key, labelOf));
  const skipped = named(plan.skipped);
  // The chart's own dates win over the range.
  const overridden = [...(plan.dateOverridden ? ["Date range"] : []), ...named(plan.overridden)];
  const refused = named(plan.refused);
  // A tile ignoring every dashboard filter says so once, not filter by filter.
  const ignored = tile.ignoreDashboardFilters
    ? []
    : [...(view.dateRange && tile.ignoreDateRange ? ["Date range"] : []), ...named(plan.ignored)];
  const notes: string[] = [];
  if (
    view.dateRange &&
    !broken &&
    !plan.appliesDate &&
    !plan.dateOverridden &&
    !ignoresDateRange(tile)
  )
    notes.push("date range doesn't apply");
  if (tile.ignoreDashboardFilters && (view.dateRange || view.filters.length))
    notes.push("dashboard filters turned off for this chart");
  if (skipped.length)
    notes.push(`${skipped.join(", ")} filter${skipped.length > 1 ? "s don't" : " doesn't"} apply`);
  if (overridden.length) notes.push(`${overridden.join(", ")} set by this chart`);
  // Say why a filter that exists here still didn't narrow the tile.
  if (refused.length) notes.push(`${refused.join(", ")} can't be compared that way here`);
  if (ignored.length) notes.push(`${ignored.join(", ")} turned off for this chart`);
  // A number compares one range with the one before: it needs a range.
  if (tile.compare && comparesTotal(tile) && !view.dateRange)
    notes.push("set a date range to compare");
  return notes;
}

/** What narrowed a tile from the dashboard, as words for its header. */
export function tileNarrowedBy(
  view: DashboardFilters,
  plan: TileFilterPlan,
  labelOf: Label,
): string[] {
  return [
    ...(plan.appliesDate && view.dateRange ? [dateRangeLabel(view.dateRange)] : []),
    ...plan.applied.flatMap((key) => {
      const filter = view.filters.find((item) => sharedFilterKey(item) === key);
      return filter ? [describeSharedFilter(filter, labelOf)] : [];
    }),
  ];
}

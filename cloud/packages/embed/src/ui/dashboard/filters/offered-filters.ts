import type { DashboardDatasetFields } from "../lib/field-catalog";
import type { DashboardDatasetFilters, DashboardFilterOption } from "../lib/tile-query";
import type { FilterGroup } from "./types";

/**
 * What the filter bar offers from the datasets its tiles use: every filter
 * once by name (the first dataset's), and each dataset's own for the menu.
 */
export function offeredFilters(
  used: readonly DashboardDatasetFilters[],
  fields: readonly DashboardDatasetFields[],
): { readonly options: readonly DashboardFilterOption[]; readonly groups: readonly FilterGroup[] } {
  const byName = new Map<string, DashboardFilterOption>();
  for (const option of used.flatMap((entry) => entry.filters))
    if (!byName.has(option.name)) byName.set(option.name, option);
  const groups = used.flatMap((entry): FilterGroup[] => {
    // The dataset's own time is what the date range covers; a filter with no conditions can't be set.
    const options = entry.filters.filter(
      (option) => option.name !== entry.dateFilter && option.operators.length > 0,
    );
    const label = fields.find((item) => item.dataset === entry.dataset)?.label;
    return options.length ? [{ dataset: entry.dataset, ...(label ? { label } : {}), options }] : [];
  });
  return { options: [...byName.values()], groups };
}

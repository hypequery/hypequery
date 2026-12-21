import type { AnswerSource } from "../../answer-source";
import type { Scalar } from "../lib/filter-value";
import { filterValuesQuery, type DashboardDatasetFilters } from "../lib/tile-query";
import type { DashboardViewState } from "../lib/view-state";
import type { FilterValue, ValueLoader } from "./types";

const scalar = (value: unknown): Scalar =>
  value === null ||
  typeof value === "string" ||
  typeof value === "number" ||
  typeof value === "boolean"
    ? value
    : JSON.stringify(value);

/**
 * Lists a filter's values from the first tile dataset that can group by its
 * field, through the viewer's own query path (the source's answers); with a search,
 * the values containing it, so a field with a million values can be
 * searched beyond its top 100.
 */
export function valueLoader(
  answers: AnswerSource,
  used: readonly DashboardDatasetFilters[],
  view: DashboardViewState,
  now: Date,
): ValueLoader {
  return (name, signal, search) => {
    for (const entry of used) {
      // A search only goes where the field can be searched; elsewhere the list filters itself.
      if (search && !entry.filters.some((option) => option.name === name && option.searchable))
        continue;
      const query = filterValuesQuery(name, view, entry, now, search);
      if (!query) continue;
      const field = query.dimensions![0]!;
      const count = entry.countMeasure;
      return Promise.resolve(answers.runQuery(entry.dataset, query, signal)).then((result) => {
        const rows = "rows" in result ? result.rows : result;
        const values = new Map<string, FilterValue>();
        for (const row of rows) {
          const value = scalar(row[field]);
          const key = `${typeof value}:${String(value)}`;
          if (!values.has(key))
            values.set(key, { value, count: count ? Number(row[count] ?? 0) : null });
        }
        return [...values.values()];
      });
    }
    return null;
  };
}

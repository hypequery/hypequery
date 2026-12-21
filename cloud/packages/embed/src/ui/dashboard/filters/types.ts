import type { Scalar } from "../lib/filter-value";
import type { DashboardFilterOption } from "../lib/tile-query";

/** One value a filter's field takes, and how many rows have it when the dataset counts rows. */
export type FilterValue = { readonly value: Scalar; readonly count: number | null };

/**
 * Lists a filter's values under the viewer's other filters, or null when its
 * field can't be listed (the chip then takes a typed value). With `search`,
 * the values containing it, where the field can be searched on the server.
 */
export type ValueLoader = (
  filter: string,
  signal: AbortSignal,
  search?: string,
) => Promise<readonly FilterValue[]> | null;

/** The filters one dataset offers the field menu. */
export type FilterGroup = {
  readonly dataset: string;
  /** How the dataset reads, where the data model names it; its id otherwise. */
  readonly label?: string;
  readonly options: readonly DashboardFilterOption[];
};

/** Which chip's menu is open, and from which part: the field and value parts both open the values. */
export type OpenMenu = {
  readonly chip: string;
  readonly menu: "field" | "values" | "condition";
} | null;

/** The date chip's key in `OpenMenu`; filter names are identifiers, so it can't collide. */
export const DATE_CHIP = "date range";

import {
  isSharedGroup,
  type DashboardFilterOption,
  type SharedCondition,
  type SharedFilter,
} from "./tile-query";

/** The filter that clicking a category of `field` sets, if one can hold a value of it. */
export const categoryFilter = (
  options: readonly DashboardFilterOption[],
  field: string,
): DashboardFilterOption | undefined =>
  options.find(
    (option) =>
      option.field === field &&
      (option.operators.includes("eq") || option.operators.includes("in")),
  );

/** The view's filters with a clicked category added to its filter, or taken off again. */
export function withCategoryToggled(
  filters: readonly SharedFilter[],
  option: DashboardFilterOption,
  value: string,
): SharedFilter[] {
  // The bar's own chip for the filter; an "any of" group that reads it stays as it is.
  const plain = (filter: SharedFilter): filter is SharedCondition =>
    !isSharedGroup(filter) && filter.filter === option.name;
  const current = filters.find(plain);
  const values =
    current && "value" in current
      ? (Array.isArray(current.value) ? current.value : [current.value]).map(String)
      : [];
  const next = values.includes(value)
    ? values.filter((item) => item !== value)
    : [...values, value];
  const others = filters.filter((item) => !plain(item));
  if (!next.length) return others;
  const typed = (text: string) =>
    option.type === "number" ? Number(text) : option.type === "boolean" ? text === "true" : text;
  return [
    ...others,
    next.length === 1 || !option.operators.includes("in")
      ? { filter: option.name, operator: "eq", value: typed(next.at(-1)!) }
      : { filter: option.name, operator: "in", value: next.map(typed) },
  ];
}

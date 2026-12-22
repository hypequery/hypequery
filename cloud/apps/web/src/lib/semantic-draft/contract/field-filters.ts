import {
  type ProtocolDatasetDimension,
  type ProtocolDatasetFilter,
  type ProtocolDeploymentDatasetAnyVersion,
  type ProtocolExpression,
  type ProtocolIdentifier,
  type ProtocolQualifiedIdentifier,
} from "@hypequery/protocol";
import { defaultFilterOperators } from "@/lib/filter-operators";
import { datasetAllowedFilters } from "@/lib/contracts";

export { defaultFilterOperators } from "@/lib/filter-operators";

type Dataset = ProtocolDeploymentDatasetAnyVersion;

const same = (a: unknown, b: unknown) => String(a) === String(b);
const qualified = (name: unknown) => name as ProtocolQualifiedIdentifier;
/** Field names each measure's fixed filters compare, with the value operators they use. */
function measureFilterUses(dataset: Dataset) {
  const uses = new Map<string, Set<string>>();
  for (const measure of dataset.measures) {
    if ("kind" in measure) continue;
    for (const filter of measure.filters as readonly ProtocolExpression[]) {
      if (filter.kind !== "comparison" || filter.left.kind !== "reference") continue;
      const name = String(filter.left.name);
      const operators = uses.get(name) ?? new Set<string>();
      if (filter.operator !== "isNull" && filter.operator !== "isNotNull")
        operators.add(filter.operator);
      uses.set(name, operators);
    }
  }
  return uses;
}

/**
 * A filter the app generated for a filterable dimension before Datasets took the
 * union itself: named after its dimension, default operators, no copy.
 * Models published then still carry them; they are redundant but harmless.
 */
export function isGeneratedFieldFilter(dataset: Dataset, filter: ProtocolDatasetFilter): boolean {
  const dimension = dataset.dimensions.find((item) => same(item.name, filter.name));
  if (!dimension || !same(filter.field, filter.name)) return false;
  return (
    Object.keys(filter).every((key) => ["name", "field", "operators"].includes(key)) &&
    filter.operators.join() === defaultFilterOperators(dimension.type).join()
  );
}

/**
 * The filter queries use for `dimension`, or null when they cannot filter on it.
 * Datasets 0.28 takes the union of declared filters and filterable dimensions
 * (RFC 0024): a filterable dimension, or one with a filter named after it, is
 * filtered by its own name; one marked not filterable is reached only through
 * a declared filter on it (the drafter's older `plan_filter` names).
 */
export function filterNameOf(dataset: Dataset, dimension: ProtocolDatasetDimension): string | null {
  const name = String(dimension.name);
  // A declared filter takes its name even when it reads another field (Core's effectiveFilters).
  const own = datasetAllowedFilters(dataset).find((filter) => same(filter.name, name));
  if (own ? same(own.field, name) : dimension.filterable) return name;
  return datasetAllowedFilters(dataset).find((filter) => same(filter.field, name))?.name ?? null;
}

/**
 * Turning Filterable off on `dimension` removes the filters that read it, except
 * aliases a measure's fixed filter still names.
 */
export function withoutFieldFilters(
  dataset: Dataset,
  dimension: string,
): readonly ProtocolDatasetFilter[] {
  const measureUses = measureFilterUses(dataset);
  return datasetAllowedFilters(dataset).filter(
    (filter) =>
      !same(filter.field, dimension) ||
      (!same(filter.name, filter.field) && measureUses.has(String(filter.name))),
  );
}

/**
 * Carries a dimension's own filter along when it is renamed, and drops it when
 * the dimension is removed, so its overrides follow and nothing points at a
 * dimension that is gone. Other filters on it still block the change.
 */
export function moveFieldFilter(
  dataset: Dataset,
  from: string,
  to: string | null,
): readonly ProtocolDatasetFilter[] {
  return datasetAllowedFilters(dataset).flatMap((filter) => {
    if (!same(filter.name, from) || !same(filter.field, from)) return [filter];
    return to === null
      ? []
      : [{ ...filter, name: to as unknown as ProtocolIdentifier, field: qualified(to) }];
  });
}

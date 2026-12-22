import type { ProtocolDeploymentContractAnyVersion, ProtocolExpression } from "@hypequery/protocol";
import { datasetAllowedFilters } from "@/lib/contracts";

/** Every name an expression references, in order (repeats kept). */
export function expressionReferences(expression: ProtocolExpression): string[] {
  if (expression.kind === "reference") return [expression.name];
  return Object.values(expression).flatMap((value): string[] => {
    if (Array.isArray(value))
      return value.flatMap((item) =>
        item && typeof item === "object" && "kind" in item
          ? expressionReferences(item as ProtocolExpression)
          : [],
      );
    return value && typeof value === "object" && "kind" in value
      ? expressionReferences(value as ProtocolExpression)
      : [];
  });
}

/**
 * Something that names a dimension. `name` is the filter, measure or
 * relationship; `relationship` an incoming join as `dataset.relationship`;
 * `crossDefaults` the dataset whose defaults name it through a join.
 */
export type DimensionDependent =
  | { readonly kind: "defaults" | "timeField" | "tenantKey"; readonly name?: undefined }
  | {
      readonly kind: "filter" | "measure" | "relationship" | "incoming" | "crossDefaults";
      readonly name: string;
    };

/**
 * Everything that names a dimension, so it is not removed or renamed from
 * under them. Semantic references are matched before a removed name can fall
 * back to a physical column. The editor and the assistant both read this.
 */
export function dimensionDependents(
  contract: ProtocolDeploymentContractAnyVersion,
  datasetName: string,
  name: string,
): DimensionDependent[] {
  const dataset = contract.datasets.find((item) => item.name === datasetName);
  if (!dataset) return [];
  const dependents: DimensionDependent[] = [];
  if (dataset.defaults?.dimensions?.some((field) => String(field) === name))
    dependents.push({ kind: "defaults" });
  if (dataset.timeField === name) dependents.push({ kind: "timeField" });
  if (dataset.tenant.kind === "required" && dataset.tenant.field === name)
    dependents.push({ kind: "tenantKey" });
  // Its own filter, named after it, is renamed or removed with it.
  for (const filter of datasetAllowedFilters(dataset))
    if (filter.field === name && filter.name !== name)
      dependents.push({ kind: "filter", name: filter.name });
  // A filter of that name (on another field) is what a measure filter's reference reads.
  const shadowed = datasetAllowedFilters(dataset).some(
    (item) => item.name === name && item.field !== name,
  );
  for (const measure of dataset.measures)
    if (
      !("kind" in measure) &&
      (measure.field === name ||
        measure.argField === name ||
        (!shadowed &&
          measure.filters.some((filter) => expressionReferences(filter).includes(name))))
    )
      dependents.push({ kind: "measure", name: measure.name });
  for (const relationship of dataset.relationships)
    if (relationship.from === name)
      dependents.push({ kind: "relationship", name: relationship.name });
  for (const item of contract.datasets)
    for (const relationship of item.relationships) {
      if (relationship.target !== dataset.name) continue;
      if (relationship.to === name)
        dependents.push({ kind: "incoming", name: `${item.name}.${relationship.name}` });
      if (
        item.defaults?.dimensions?.some((field) => String(field) === `${relationship.name}.${name}`)
      )
        dependents.push({ kind: "crossDefaults", name: item.name });
    }
  const seen = new Set<string>();
  return dependents.filter((dependent) => {
    const key = `${dependent.kind}\n${dependent.name ?? ""}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** Per kind: where it is listed (equal ranks keep their found order) and how it reads. */
type Wording = Record<DimensionDependent["kind"], readonly [number, (name: string) => string]>;
const worded = (dependents: readonly DimensionDependent[], wording: Wording) =>
  [...dependents]
    .sort((a, b) => wording[a.kind][0] - wording[b.kind][0])
    .map((dependent) => wording[dependent.kind][1](dependent.name ?? ""));

/** The assistant's wording, e.g. `filter "f", the time field`. */
export function assistantDependentLabels(dependents: readonly DimensionDependent[]): string[] {
  return worded(dependents, {
    filter: [0, (name) => `filter "${name}"`],
    timeField: [1, () => "the time field"],
    tenantKey: [2, () => "the tenant key"],
    defaults: [3, () => "the default dimensions"],
    relationship: [4, (name) => `relationship "${name}"`],
    incoming: [5, (name) => `relationship "${name}"`],
    crossDefaults: [5, (name) => `the default dimensions of "${name}"`],
    measure: [6, (name) => `measure "${name}"`],
  });
}

/** The editor's wording, e.g. `default dimensions, filter f`. */
export function editorDependentLabels(dependents: readonly DimensionDependent[]): string[] {
  return worded(dependents, {
    defaults: [0, () => "default dimensions"],
    timeField: [1, () => "time field"],
    filter: [2, (name) => `filter ${name}`],
    measure: [3, (name) => `measure ${name}`],
    relationship: [4, (name) => `relationship ${name}`],
    incoming: [5, (name) => name],
    crossDefaults: [5, (name) => `${name} default dimensions`],
    tenantKey: [6, () => "tenant key"],
  });
}

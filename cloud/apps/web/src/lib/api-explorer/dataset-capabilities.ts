import type { ProtocolSchema } from "@hypequery/protocol";

export type DatasetFilterCapability = {
  readonly field: string;
  readonly operators: readonly string[];
};
export type DatasetQueryCapabilities = {
  readonly dimensions: readonly string[];
  readonly measures: readonly string[];
  /** Each declared filter once, with every operator it takes (`inDateRange` included). */
  readonly filters: readonly DatasetFilterCapability[];
  /** Named segments, on a dataset that declares some (contract 3). */
  readonly segments: readonly string[];
  /** The time axes `timeKey` may name, when there is more than one (contract 3). */
  readonly timeKeys: readonly string[];
  /** The grains `by` takes; empty without a time key. */
  readonly grains: readonly string[];
};

function stringValues(schema: ProtocolSchema | undefined) {
  if (!schema) return [];
  if (schema.kind === "enum")
    return schema.values.filter((value): value is string => typeof value === "string");
  if (schema.kind === "literal" && typeof schema.value === "string") return [schema.value];
  return [];
}

const arrayItem = (schema: ProtocolSchema | undefined) =>
  schema?.kind === "array" ? schema.items : undefined;
function objectProperty(schema: ProtocolSchema, name: string) {
  if (schema.kind !== "object") return undefined;
  return Object.entries(schema.properties).find(([propertyName]) => propertyName === name)?.[1];
}

function filterCapability(schema: ProtocolSchema) {
  if (schema.kind !== "object") return null;
  const fields = stringValues(objectProperty(schema, "field"));
  const operators = stringValues(objectProperty(schema, "operator"));
  if (fields.length !== 1 || !operators.length) return null;
  return Object.freeze({ field: fields[0]!, operators: Object.freeze(operators) });
}

export function datasetQueryCapabilities(schema: ProtocolSchema): DatasetQueryCapabilities | null {
  if (schema.kind !== "object") return null;
  const dimensions = stringValues(arrayItem(objectProperty(schema, "dimensions")));
  const measures = stringValues(arrayItem(objectProperty(schema, "measures")));
  const filterItems = arrayItem(objectProperty(schema, "filters"));
  const variants =
    filterItems?.kind === "union" ? filterItems.variants : filterItems ? [filterItems] : [];
  // A field may have several variants (its comparisons, and `inDateRange` on a time key);
  // expression variants name no field and are skipped.
  const operators = new Map<string, string[]>();
  for (const filter of variants.map(filterCapability)) {
    if (!filter) continue;
    const known = operators.get(filter.field) ?? [];
    operators.set(filter.field, [...new Set([...known, ...filter.operators])]);
  }
  const filters = [...operators].map(([field, list]) =>
    Object.freeze({ field, operators: Object.freeze(list) }),
  );
  if (!dimensions.length && !measures.length && !filters.length) return null;
  return Object.freeze({
    dimensions: Object.freeze(dimensions),
    measures: Object.freeze(measures),
    filters: Object.freeze(filters),
    segments: Object.freeze(stringValues(arrayItem(objectProperty(schema, "segments")))),
    timeKeys: Object.freeze(stringValues(objectProperty(schema, "timeKey"))),
    grains: Object.freeze(stringValues(objectProperty(schema, "by"))),
  });
}

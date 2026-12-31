import type { ProtocolFieldVisibility } from "@hypequery/protocol";
import {
  datasetAllowedFilters,
  datasetSegments,
  withAllowedFilters,
  type AnyContract,
  type AnyDataset,
} from "@/lib/contracts";

/**
 * A release without the datasets closed to a member, and the record the data
 * plane enforces the same thing with. A join into a closed dataset goes with
 * every field it gave, so what is left reads as if the dataset had never been
 * there.
 */

type Named = { readonly name: unknown };

/** Whether any string in the value is one of `names`, or a field of one of the joins. */
function mentions(value: unknown, names: ReadonlySet<string>, joins: ReadonlySet<string>): boolean {
  if (typeof value === "string")
    return names.has(value) || (value.includes(".") && joins.has(value.split(".", 1)[0]!));
  if (Array.isArray(value)) return value.some((item) => mentions(item, names, joins));
  if (typeof value !== "object" || value === null) return false;
  return Object.values(value).some((item) => mentions(item, names, joins));
}

function narrowDataset(dataset: AnyDataset, closed: ReadonlySet<string>): AnyDataset {
  const joins = new Set(
    dataset.relationships
      .filter((relationship) => closed.has(String(relationship.target)))
      .map((relationship) => String(relationship.name)),
  );
  if (joins.size === 0) return dataset;
  const filters = datasetAllowedFilters(dataset);
  const keptFilters = filters.filter((filter) => !mentions(filter.field, new Set(), joins));
  const gone = new Set(
    filters.filter((filter) => !keptFilters.includes(filter)).map((filter) => String(filter.name)),
  );
  // A measure over a filter or field that went goes too, and so does one computed from it.
  let measures = dataset.measures as readonly Named[];
  for (let dropped = true; dropped;) {
    const kept = measures.filter(
      (measure) => !mentions({ ...measure, name: undefined }, gone, joins),
    );
    dropped = kept.length < measures.length;
    for (const measure of measures) if (!kept.includes(measure)) gone.add(String(measure.name));
    measures = kept;
  }
  const segments = datasetSegments(dataset);
  const { defaults, ...rest } = dataset;
  return withAllowedFilters(
    {
      ...rest,
      ...(defaults && !mentions(defaults, gone, joins) ? { defaults } : {}),
      ...(segments.length
        ? { segments: segments.filter((segment) => !mentions(segment.predicate, gone, joins)) }
        : {}),
      measures,
      relationships: dataset.relationships.filter(
        (relationship) => !joins.has(String(relationship.name)),
      ),
    } as unknown as AnyDataset,
    keptFilters,
  );
}

export function withoutDatasets<Contract extends AnyContract>(
  contract: Contract,
  closed: ReadonlySet<string>,
): Contract {
  if (closed.size === 0) return contract;
  return {
    ...contract,
    datasets: (contract.datasets as readonly AnyDataset[])
      .filter((dataset) => !closed.has(String(dataset.name)))
      .map((dataset) => narrowDataset(dataset, closed)),
  } as Contract;
}

/**
 * The same, as the visibility record the executor's data plane enforces (RFC
 * 0019): every open dataset whole, except measures that read a closed one. A
 * dataset missing from it, and any join into one, is refused as unknown.
 */
export function openDatasetVisibility(
  contract: AnyContract,
  closed: ReadonlySet<string>,
): ProtocolFieldVisibility {
  const measuresOf = new Map(
    contract.datasets.map((dataset) => [String(dataset.name), dataset.measures.length]),
  );
  return {
    kind: "hypequery-field-visibility",
    version: 1,
    datasets: Object.fromEntries(
      withoutDatasets(contract, closed).datasets.map((dataset) => [
        String(dataset.name),
        {
          dimensions: "*" as const,
          measures:
            dataset.measures.length === measuresOf.get(String(dataset.name))
              ? ("*" as const)
              : dataset.measures.map((measure) => String(measure.name)),
        },
      ]),
    ),
  };
}

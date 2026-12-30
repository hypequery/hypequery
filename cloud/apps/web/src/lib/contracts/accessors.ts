import type {
  ProtocolDatasetFilter,
  ProtocolDatasetSegment,
  ProtocolDatasetShiftMeasure,
  ProtocolDatasetWindowMeasure,
  ProtocolDeploymentContractAnyVersion,
  ProtocolDeploymentDatasetAnyVersion,
  ProtocolDeploymentDatasetV3,
  ProtocolQueryTimeGrain,
} from "@hypequery/protocol";

/**
 * The app reads deployment contracts 2 and 3 (RFC 0015) through this module, so
 * no reader branches on `version` itself and none sees an empty filter list on
 * a contract 3 dataset, whose allow-list is `allowedFilters` rather than
 * `filters`.
 */
export type AnyContract = ProtocolDeploymentContractAnyVersion;
export type AnyDataset = ProtocolDeploymentDatasetAnyVersion;
export type AnyMeasure = AnyDataset["measures"][number];

/** A contract 3 dataset: the only one with `allowedFilters`. */
export function isDatasetV3(dataset: AnyDataset): dataset is ProtocolDeploymentDatasetV3 {
  return "allowedFilters" in dataset;
}

/** The dataset's filter allow-list: `filters` on contract 2, `allowedFilters` on contract 3. */
export function datasetAllowedFilters(dataset: AnyDataset): readonly ProtocolDatasetFilter[] {
  return isDatasetV3(dataset) ? dataset.allowedFilters : dataset.filters;
}

/** The dataset's named segments (contract 3 only); `[]` on contract 2. */
export function datasetSegments(dataset: AnyDataset): readonly ProtocolDatasetSegment[] {
  return isDatasetV3(dataset) ? (dataset.segments ?? []) : [];
}

/** Further time axes a query may select with `timeKey` (RFC 0029); `[]` on contract 2. */
export function datasetAlternateTimeFields(dataset: AnyDataset): readonly string[] {
  return isDatasetV3(dataset) ? (dataset.alternateTimeFields ?? []) : [];
}

/** Every time axis a query may name: the time field first, then the alternates. */
export function datasetTimeKeys(dataset: AnyDataset): readonly string[] {
  if (dataset.timeField === undefined) return [];
  return [dataset.timeField, ...datasetAlternateTimeFields(dataset)];
}

/** Every grain a query may bucket by, finest first. */
export const QUERY_TIME_GRAINS: readonly ProtocolQueryTimeGrain[] = Object.freeze([
  "minute",
  "hour",
  "day",
  "week",
  "month",
  "quarter",
  "year",
]);

/**
 * The time grains a query may bucket this dataset by: all of them on either
 * contract version, since a query's grain is an expression extension 2
 * feature of the operation, not of the deployment (only a dataset's default
 * grain needs contract 3 to be sub-day). Empty without a time field. Which
 * grains each app surface serves is `servedGrains`.
 */
export function datasetGrains(dataset: AnyDataset): readonly ProtocolQueryTimeGrain[] {
  return dataset.timeField === undefined ? [] : QUERY_TIME_GRAINS;
}

/**
 * The expression extension a contract's own expressions are validated under:
 * 2 for contract 3 (its measure filters and segment predicates). Not what a
 * query against it may use: the executor accepts extension 2 operations on
 * either version (see `served-capabilities.ts`).
 */
export function contractExpressionExtension(contract: Pick<AnyContract, "version">): 1 | 2 {
  return contract.version === 3 ? 2 : 1;
}

/**
 * The dataset with its filter allow-list replaced, under the key its version
 * uses (`filters` on contract 2, `allowedFilters` on contract 3).
 */
export function withAllowedFilters<Dataset extends AnyDataset>(
  dataset: Dataset,
  filters: readonly ProtocolDatasetFilter[],
): Dataset {
  return (
    isDatasetV3(dataset) ? { ...dataset, allowedFilters: filters } : { ...dataset, filters }
  ) as Dataset;
}

/** A base aggregate measure: it reads the dataset's rows, not another measure. */
export function isBaseMeasure(
  measure: AnyMeasure,
): measure is Extract<AnyMeasure, { readonly aggregation: unknown }> {
  return !("kind" in measure);
}

/** A contract 3 window or shift measure over a base measure. */
export function isTimeMeasure(
  measure: AnyMeasure,
): measure is ProtocolDatasetWindowMeasure | ProtocolDatasetShiftMeasure {
  return "kind" in measure && (measure.kind === "window" || measure.kind === "shift");
}

/** A derived measure: a formula over the dataset's other measures. */
export function isDerivedMeasure(
  measure: AnyMeasure,
): measure is Extract<AnyMeasure, { readonly kind: "derived" }> {
  return "kind" in measure && measure.kind === "derived";
}

/**
 * The measures this one is computed from: a formula's inputs, or the one
 * measure a window, shift, nested or total measure reads. Empty for a base
 * measure.
 */
export function measureInputs(measure: AnyMeasure): readonly string[] {
  if (isDerivedMeasure(measure)) return measure.uses.map((use) => String(use.measure));
  return "measure" in measure ? [String(measure.measure)] : [];
}

/** The base measures a measure is computed from, however many steps down; itself for a base one. */
export function baseMeasureNames(dataset: AnyDataset, measure: AnyMeasure): readonly string[] {
  const byName = new Map(
    (dataset.measures as readonly AnyMeasure[]).map((item) => [String(item.name), item]),
  );
  const seen = new Set<string>();
  const visit = (name: string): readonly string[] => {
    if (seen.has(name)) return [];
    seen.add(name);
    const found = byName.get(name);
    return found && !isBaseMeasure(found) ? measureInputs(found).flatMap(visit) : [name];
  };
  return visit(String(measure.name));
}

import type {
  ProtocolDatasetFilter,
  ProtocolDatasetMeasure,
  ProtocolDatasetMeasureV3,
  ProtocolDeploymentContractAnyVersion,
  ProtocolDeploymentDatasetAnyVersion,
} from "@hypequery/protocol";

/** A base aggregate measure of either deployment contract version (RFC 0015). */
export type BaseMeasure = ProtocolDatasetMeasure | ProtocolDatasetMeasureV3;

/**
 * A dataset's filter allow-list on either deployment contract version:
 * `filters` on contract 2, `allowedFilters` on contract 3 (RFC 0015).
 */
export function datasetAllowedFilters(
  dataset: ProtocolDeploymentDatasetAnyVersion,
): readonly ProtocolDatasetFilter[] {
  return "allowedFilters" in dataset ? dataset.allowedFilters : dataset.filters;
}

const SUB_DAY_GRAINS = new Set(["minute", "hour"]);

/** What contract 2 can't express (RFC 0015): Core's rule for the lowest version. */
function usesContract3Feature(dataset: ProtocolDeploymentDatasetAnyVersion): boolean {
  if (!("allowedFilters" in dataset)) return false;
  return (
    (dataset.segments?.length ?? 0) > 0 ||
    (dataset.alternateTimeFields?.length ?? 0) > 0 ||
    (dataset.defaults?.timeGrain !== undefined && SUB_DAY_GRAINS.has(dataset.defaults.timeGrain)) ||
    (dataset.measures ?? []).some(
      (measure) =>
        ("aggregation" in measure && measure.aggregation === "approxCountDistinct") ||
        ("kind" in measure && (measure.kind === "window" || measure.kind === "shift")),
    )
  );
}

/**
 * A contract in the shape of the lowest version that expresses it, without
 * validating: a contract 3 that uses no contract 3 feature comes back with
 * contract 2's keys (`filters`, no `segments` or `approximate` markers), as
 * Core's `validateProtocolDeploymentContractAtLowestVersion` lowers it. For
 * fingerprints of drafts, which may be invalid while edited and are edited in
 * the contract 3 shape, so the shape alone never changes a fingerprint.
 */
export function lowestVersionShape(
  contract: ProtocolDeploymentContractAnyVersion,
): ProtocolDeploymentContractAnyVersion {
  if (contract.version !== 3 || contract.datasets.some(usesContract3Feature)) return contract;
  return {
    kind: contract.kind,
    version: 2,
    datasets: contract.datasets.map((dataset) => {
      const { allowedFilters, segments: _segments, measures, ...rest } = dataset;
      void _segments;
      return {
        ...rest,
        filters: allowedFilters,
        measures: (measures ?? []).map((measure) => {
          const { approximate: _approximate, ...plain } = measure as typeof measure & {
            approximate?: true;
          };
          void _approximate;
          return plain;
        }),
      };
    }),
  } as ProtocolDeploymentContractAnyVersion;
}

import {
  isApproximateStateFunction,
  prepareProtocolDeploymentContractAnyVersion,
  validateProtocolDeploymentContractAtLowestVersion,
  type PreparedProtocolDeploymentContractAnyVersion,
  type ProtocolDeploymentContractV3,
  type ProtocolDeploymentDatasetV3,
} from "@hypequery/protocol";
import type { AnyContract, AnyDataset } from "./accessors";

/**
 * An app-owned draft as it is edited and stored in its working copy: always
 * the contract 3 shape, so every writer uses `allowedFilters`. Not
 * necessarily a valid contract 3 (see `upgradeContract2To3`).
 */
export type DraftContract = ProtocolDeploymentContractV3;
export type DraftDataset = ProtocolDeploymentDatasetV3;

type Json = Record<string, unknown>;
const isRecord = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** A base measure whose value is an estimate (Core's rule): approxCountDistinct, or a merge of estimated states. */
function estimates(measure: Json): boolean {
  return (
    measure.aggregation === "approxCountDistinct" ||
    (measure.aggregation === "merge" &&
      typeof measure.stateFunction === "string" &&
      isApproximateStateFunction(measure.stateFunction))
  );
}

/**
 * Contract 3 marks every approximate measure `approximate: true`, exactly
 * (RFC 0015): a base measure that estimates, and a window, shift or derived
 * measure over one. The marker is derived data, so the app sets it rather than
 * asking editors to: a contract 2 `merge` of `uniq` states needs it in the
 * contract 3 shape, and lowering to contract 2 drops it again. Anything that
 * isn't a contract 3 shaped value is returned as is, for the validator.
 */
function withApproximateMarkers<T>(input: T): T {
  if (!isRecord(input) || input.version !== 3 || !Array.isArray(input.datasets)) return input;
  const datasets = input.datasets.map((dataset) => {
    if (!isRecord(dataset) || !Array.isArray(dataset.measures)) return dataset;
    const measures = dataset.measures as unknown[];
    const byName = new Map(
      measures.filter(isRecord).map((measure) => [measure.name, measure] as const),
    );
    const approximate = (name: unknown, seen: Set<unknown>): boolean => {
      const measure = byName.get(name);
      if (!measure || seen.has(name)) return false;
      seen.add(name);
      if (measure.kind === undefined) return estimates(measure);
      if (measure.kind === "window" || measure.kind === "shift")
        return approximate(measure.measure, seen);
      if (measure.kind === "derived" && Array.isArray(measure.uses))
        return measure.uses.some((use) => isRecord(use) && approximate(use.measure, seen));
      return measure.approximate === true;
    };
    return {
      ...dataset,
      measures: measures.map((measure) => {
        if (!isRecord(measure)) return measure;
        const { approximate: _marker, ...rest } = measure;
        void _marker;
        return approximate(measure.name, new Set()) ? { ...rest, approximate: true } : rest;
      }),
    };
  });
  return { ...input, datasets } as T;
}

/**
 * The contract 3 shape of a contract 2 contract: each dataset's `filters`
 * becomes `allowedFilters`, and approximate measures are marked. A contract 3
 * contract is returned unchanged.
 *
 * For app-owned drafts only. A CLI release is signed, and its identity is
 * version-specific, so it is never rewritten. The result is deliberately not
 * validated: under Core's lowest-version rule a contract that uses no contract
 * 3 feature is only valid as contract 2, so this shape is what the app edits in,
 * and `prepareAuthoredContract` is what stores, hashes and publishes it.
 */
export function upgradeContract2To3(contract: AnyContract): ProtocolDeploymentContractV3 {
  // Shape, not the version field, decides: a hand-built value may carry
  // `version: 3` over contract 2 shaped datasets, and those still need `allowedFilters`.
  if (contract.version === 3 && contract.datasets.every((dataset) => "allowedFilters" in dataset))
    return contract;
  return withApproximateMarkers({
    kind: contract.kind,
    version: 3,
    datasets: Object.freeze(
      (contract.datasets as readonly AnyDataset[]).map((dataset): ProtocolDeploymentDatasetV3 => {
        if ("allowedFilters" in dataset) return dataset;
        const { filters, defaults, ...rest } = dataset;
        return Object.freeze({
          ...rest,
          ...(defaults === undefined ? {} : { defaults }),
          allowedFilters: filters ?? [],
        });
      }),
    ),
  } satisfies ProtocolDeploymentContractV3);
}

/**
 * Validates, canonically encodes and identifies a contract the app authored, at
 * the lowest version that can express it (RFC 0015): contract 3 when it uses a
 * segment, window or shift measure, `approxCountDistinct`, an alternate time
 * field or a sub-day default grain, and contract 2 otherwise. Accepts either
 * shape, so a draft edited in the contract 3 shape keeps the contract 2
 * identity it had until it gains a contract 3 feature. Approximate markers
 * are set from the measures first (`withApproximateMarkers`).
 */
export function prepareAuthoredContract(
  input: unknown,
): PreparedProtocolDeploymentContractAnyVersion {
  return prepareProtocolDeploymentContractAnyVersion(
    validateProtocolDeploymentContractAtLowestVersion(withApproximateMarkers(input)),
  );
}

/**
 * A draft contract validated as the app would publish it (`prepareAuthoredContract`)
 * and returned in the contract 3 shape drafts are edited in. Throws what the
 * protocol refuses, with its path.
 */
export function prepareDraftContract(input: unknown): ProtocolDeploymentContractV3 {
  return upgradeContract2To3(prepareAuthoredContract(input).contract);
}

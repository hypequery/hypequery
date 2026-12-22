import type { ProtocolDeploymentContractAnyVersion } from "@hypequery/protocol";
import { defaultFilterOperators } from "@/lib/filter-operators";
import { datasetAllowedFilters } from "@/lib/contracts";

type ContractDataset = ProtocolDeploymentContractAnyVersion["datasets"][number];
export type ContractFilterCapability = {
  readonly name: string;
  readonly field: string;
  readonly operators: readonly string[];
  readonly label?: string | undefined;
};

/** Declared filters plus local filterable dimensions, as RFC 0024 exposes them. */
export function effectiveFilters(dataset: ContractDataset): ContractFilterCapability[] {
  const declared: ContractFilterCapability[] = datasetAllowedFilters(dataset).map((filter) => ({
    name: String(filter.name),
    field: String(filter.field),
    operators: [...(filter.operators ?? [])],
    ...(filter.label ? { label: filter.label } : {}),
  }));
  const named = new Set(declared.map((filter) => filter.name));
  const implied = dataset.dimensions
    .filter((dimension) => dimension.filterable && !named.has(String(dimension.name)))
    .map((dimension) => ({
      name: String(dimension.name),
      field: String(dimension.name),
      operators: defaultFilterOperators(String(dimension.type)),
      ...(dimension.label ? { label: dimension.label } : {}),
    }));
  return [...declared, ...implied];
}

/** Every local or one-hop filter the semantic data plane accepts for a dataset. */
export function datasetFilterCapabilities(
  deployment: ProtocolDeploymentContractAnyVersion,
  dataset: ContractDataset,
  allowedDatasets?: ReadonlySet<string>,
): ContractFilterCapability[] {
  const local = effectiveFilters(dataset);
  const named = new Set(local.map((filter) => filter.name));
  const joined = (dataset.relationships ?? []).flatMap((relationship) => {
    if (relationship.queryable === false) return [];
    const target = deployment.datasets.find(
      (candidate) => String(candidate.name) === String(relationship.target),
    );
    if (!target || (allowedDatasets && !allowedDatasets.has(String(target.name)))) return [];
    return (target?.dimensions ?? [])
      .filter((dimension) => dimension.filterable)
      .map((dimension) => {
        const name = `${String(relationship.name)}.${String(dimension.name)}`;
        return {
          name,
          field: name,
          operators: defaultFilterOperators(String(dimension.type)),
          ...(dimension.label ? { label: dimension.label } : {}),
        };
      })
      .filter((filter) => !named.has(filter.name));
  });
  return [...local, ...joined];
}

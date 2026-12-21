import type { ProtocolDeploymentContractAnyVersion } from "@hypequery/protocol";

/** Normalize legacy exposed chat datasets without changing explicitly unexposed datasets. */
export function withEndpointPaths<Contract extends ProtocolDeploymentContractAnyVersion>(
  contract: Contract,
): Contract {
  if (!contract.datasets.some((dataset) => dataset.endpoint && dataset.endpoint.path === undefined))
    return contract;
  return {
    ...contract,
    datasets: contract.datasets.map((dataset) =>
      dataset.endpoint && dataset.endpoint.path === undefined
        ? {
            ...dataset,
            endpoint: {
              ...dataset.endpoint,
              path: `/api/analytics/datasets/${dataset.name}/query`,
            },
          }
        : dataset,
    ),
  } as Contract;
}

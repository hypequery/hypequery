import { projectAgentSafeCatalog, type AgentSafeCatalog } from "@hypequery/datasets";
import { projectAuthorizedDeploymentContract } from "@hypequery/deployment";
import type { ProtocolDeploymentContractAnyVersion } from "@hypequery/protocol";
import type { CloudSemanticExecutionPrincipal } from "@hypequery-app/execution-contract";
import { visibleFieldsOf } from "@/lib/embed-access/field-visibility";
import type { EmbedPermissionSetDatasets } from "@/lib/embed-access/types";

/**
 * What the assistant may know about the data, for one end user: the
 * agent-safe catalog (decision 0003) of the datasets their principal can
 * reach, narrowed to the fields their permission set shows (decision 0015
 * §3). A hidden dataset, field, join or time field is simply absent.
 *
 * `relationshipMeasures: false` leaves out `relationship.measure` (RFC 0015)
 * while the running executor can't run them (`executorSupports`).
 */
export function embedChatCatalog(
  deployment: ProtocolDeploymentContractAnyVersion,
  principal: CloudSemanticExecutionPrincipal,
  permission: EmbedPermissionSetDatasets,
  options: { readonly relationshipMeasures?: boolean } = {},
): AgentSafeCatalog {
  const relationshipMeasures = options.relationshipMeasures ?? true;
  const { contract, queryable } = projectAuthorizedDeploymentContract(deployment, principal);
  const byName = new Map(deployment.datasets.map((dataset) => [String(dataset.name), dataset]));
  const reachable = new Set(queryable);
  const catalog = projectAgentSafeCatalog(contract);
  return {
    datasets: catalog.datasets.flatMap((dataset) => {
      const source = byName.get(dataset.name);
      const visible =
        source && reachable.has(dataset.name) ? visibleFieldsOf(source, byName, permission) : null;
      if (!visible) return [];
      return [
        {
          ...dataset,
          timeDimension: visible.timeField ? dataset.timeDimension : null,
          dimensions: dataset.dimensions.filter((dimension) =>
            visible.dimensions.has(dimension.name),
          ),
          measures: dataset.measures.filter(
            (measure) =>
              visible.measures.has(measure.name) &&
              (relationshipMeasures || !measure.name.includes(".")),
          ),
          filters: dataset.filters.filter((filter) => visible.filters.has(filter.name)),
          relationships: dataset.relationships
            .map((relationship) => ({
              ...relationship,
              fields: relationship.fields.filter((field) =>
                visible.dimensions.has(`${relationship.name}.${field}`),
              ),
            }))
            .filter((relationship) => relationship.fields.length > 0),
          ...(dataset.defaults?.dimensions
            ? {
                defaults: {
                  ...dataset.defaults,
                  dimensions: dataset.defaults.dimensions.filter((name) =>
                    visible.dimensions.has(String(name)),
                  ),
                },
              }
            : {}),
        },
      ];
    }),
  };
}

/** The endpoint path a dataset is served at, for running a tile or answer through the gateway. */
export function datasetEndpointPath(
  deployment: ProtocolDeploymentContractAnyVersion,
  dataset: string,
) {
  return (
    deployment.datasets.find((candidate) => String(candidate.name) === dataset)?.endpoint?.path ??
    null
  );
}

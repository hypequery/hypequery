import type { ProtocolDeploymentContractAnyVersion } from "@hypequery/protocol";
import { expressionReferences } from "./dimension-dependencies";

export function filterDependents(
  contract: ProtocolDeploymentContractAnyVersion,
  datasetName: string,
  name: string,
): string[] {
  const dataset = contract.datasets.find((item) => item.name === datasetName);
  if (!dataset) return [];
  return dataset.measures.flatMap((measure) =>
    !("kind" in measure) &&
    measure.filters.some((expression) => expressionReferences(expression).includes(name))
      ? [`measure ${measure.name}`]
      : [],
  );
}

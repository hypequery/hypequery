import type { ProtocolDeploymentContractAnyVersion } from "@hypequery/protocol";
import type { DiscoveredSchema } from "@hypequery/onboard-engine/introspection";
import { measureCheckFingerprint } from "@hypequery/onboard-engine/measure-checks";
import type { GateIssue } from "./gate-types";

/** Only measured mixed-unit counterexamples block; hints and absent samples never become proof. */
export function columnSemanticsIssues(
  contract: ProtocolDeploymentContractAnyVersion,
  schema: DiscoveredSchema,
): GateIssue[] {
  const report = schema.columnSemantics;
  if (!report) return [];
  const fingerprint = measureCheckFingerprint(contract, schema);
  return report.observations.flatMap((observation) => {
    if (observation.check !== "M3" || observation.status !== "finding") return [];
    const d = contract.datasets.findIndex((dataset) => dataset.name === observation.dataset);
    const m =
      contract.datasets[d]?.measures.findIndex((measure) => measure.name === observation.measure) ??
      -1;
    if (d < 0 || m < 0) return [];
    return [
      {
        path: `$.datasets[${d}].measures[${m}]`,
        message:
          observation.fingerprint !== fingerprint
            ? "Mixed-unit evidence requires a new column semantics check before this measure can publish."
            : "Matching sampled rows contain multiple currency, unit or timezone values. Resolve the unit definition or add the intended filter before publishing.",
      },
    ];
  });
}

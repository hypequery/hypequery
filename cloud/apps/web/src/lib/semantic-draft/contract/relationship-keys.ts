// Shared by the server guard and browser components: no server imports.
import type {
  ProtocolDatasetRelationship,
  ProtocolDeploymentContractAnyVersion,
} from "@hypequery/protocol";
import { resolveFieldColumn } from "@hypequery/onboard-engine/field-column";
import type { JoinKey } from "@hypequery/onboard-engine/join-sql";
import { tableSourceOf } from "@hypequery/onboard-engine/table-source";

/**
 * The tables and columns a relationship joins on, when both keys are columns
 * of tables. Null when either side is SQL-sourced: it reads no table to check.
 */
export function relationshipKeys(
  contract: ProtocolDeploymentContractAnyVersion,
  dataset: string,
  relationship: Pick<ProtocolDatasetRelationship, "target" | "from" | "to">,
): { child: JoinKey; parent: JoinKey } | null {
  const child = contract.datasets.find((item) => item.name === dataset),
    parent = contract.datasets.find((item) => item.name === relationship.target);
  const from = child && resolveFieldColumn(child, relationship.from),
    to = parent && resolveFieldColumn(parent, relationship.to);
  const childTable = child && tableSourceOf(child),
    parentTable = parent && tableSourceOf(parent);
  return childTable && parentTable && from && to
    ? {
        child: { table: childTable, column: from },
        parent: { table: parentTable, column: to },
      }
    : null;
}

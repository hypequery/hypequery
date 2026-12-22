// Shared by server checks and browser components: no server imports.
import type { ProtocolDeploymentContractAnyVersion } from "@hypequery/protocol";

/** A dataset field's column: its dimension's column, the field itself, or null when derived. */
export function resolveFieldColumn(
  dataset: ProtocolDeploymentContractAnyVersion["datasets"][number],
  field: string,
): string | null {
  const dimension = dataset.dimensions.find((item) => item.name === field);
  if (!dimension) return field;
  return dimension.source.kind === "column" ? dimension.source.column : null;
}

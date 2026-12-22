import type { ProtocolDeploymentDatasetAnyVersion } from "@hypequery/protocol";
import { tupleElementOfSource } from "@hypequery/onboard-engine/tuple-elements";

export const DIMENSION_TYPES = ["string", "number", "boolean", "timestamp"] as const;
export type DimensionEdit = {
  originalName?: string;
  name: string;
  type: string;
  field: string;
  label: string;
  description: string;
  filterable: boolean;
  groupable: boolean;
};
export function dimensionEditOf(
  dimension: ProtocolDeploymentDatasetAnyVersion["dimensions"][number],
): DimensionEdit {
  return {
    originalName: dimension.name,
    name: dimension.name,
    type: dimension.type,
    // A tuple element is edited like a column, as `column.element`.
    field:
      dimension.source.kind === "column"
        ? dimension.source.column
        : (tupleElementOfSource(dimension.source, dimension.type) ?? ""),
    label: dimension.label ?? "",
    description: dimension.description ?? "",
    filterable: dimension.filterable,
    groupable: dimension.groupable,
  };
}

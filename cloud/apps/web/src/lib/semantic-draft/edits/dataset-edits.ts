import type { ProtocolDeploymentDatasetAnyVersion } from "@hypequery/protocol";
import { accessEditOf, type AccessEdit } from "../contract/access-input";
import { dimensionEditOf, type DimensionEdit } from "../contract/dimension-input";
import { filterEditOf, type FilterEdit } from "../contract/filter-input";
import { measureEditOf, type MeasureEdit } from "../contract/measure-input";
import { datasetAllowedFilters } from "@/lib/contracts";

/** One dataset's editable fields, as the draft editor buffers them. */
export type DatasetEdits = {
  edits: MeasureEdit[];
  access: AccessEdit | null;
  dimensions: DimensionEdit[];
  filters: FilterEdit[];
};

export function datasetEditsOf(
  dataset: ProtocolDeploymentDatasetAnyVersion | undefined,
): DatasetEdits {
  return {
    edits: dataset?.measures.map(measureEditOf) ?? [],
    access: dataset ? accessEditOf(dataset) : null,
    dimensions: dataset?.dimensions.map(dimensionEditOf) ?? [],
    filters: dataset ? datasetAllowedFilters(dataset).map(filterEditOf) : [],
  };
}

/** The rows with the open row editor's value in place (or appended when it's new). */
export function withEditor<T>(rows: readonly T[], editor: { index: number; value: T } | null) {
  return editor
    ? [...rows.slice(0, editor.index), editor.value, ...rows.slice(editor.index + 1)]
    : [...rows];
}

/** `prefix_n`, numbered after the existing rows and unused by any of them. */
export function nextName(prefix: string, rows: readonly { name: string }[]) {
  let suffix = rows.length + 1;
  while (rows.some((row) => row.name === `${prefix}_${suffix}`)) suffix++;
  return `${prefix}_${suffix}`;
}

export const sameEdits = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

import { formatExpression } from "@/lib/datasets/format";
import { mergeDefinition, mergeNote, mergeTypeLabel } from "@/lib/datasets/merge-measure";
import type { MeasureRow } from "@/components/datasets/model-table";
import type { MeasureEdit } from "../../../lib/semantic-draft/contract/measure-input";
import { type AnyMeasure, isBaseMeasure } from "@/lib/contracts";

export type MeasureEditDisplay = Pick<MeasureRow, "type" | "definition" | "filters" | "note">;

const argumentsOf = (edit: MeasureEdit) =>
  [edit.field, ...(["argMax", "argMin"].includes(edit.type) ? [edit.argField] : [])]
    .filter(Boolean)
    .join(", ");

/**
 * How the draft editor's measures table reads one row. Fixed filters and a
 * merge's state function aren't editable in the row, so they come from the
 * stored measure the row started from (`stored`), which the server keeps.
 */
export function measureEditDisplay(
  edit: MeasureEdit,
  stored: readonly AnyMeasure[] = [],
): MeasureEditDisplay {
  if (edit.type === "derived")
    return { type: "derived", definition: edit.formula, filters: [], note: null };
  const original = stored.find((measure) => measure.name === (edit.originalName ?? edit.name));
  const base = original && isBaseMeasure(original) ? original : undefined;
  const filters = base?.filters.map((filter) => formatExpression(filter)) ?? [];
  if (edit.type === "merge")
    return {
      type: mergeTypeLabel(base?.stateFunction),
      definition: mergeDefinition(edit.field, base?.stateFunction),
      filters,
      note: mergeNote(base?.stateFunction),
    };
  const aggregation = edit.type === "percentile" ? `percentile(${edit.level ?? "?"})` : edit.type;
  return {
    type: edit.type,
    definition: `${aggregation}(${argumentsOf(edit)})`,
    filters,
    note: null,
  };
}

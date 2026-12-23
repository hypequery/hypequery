"use client";
import { Checkbox } from "@/components/ui/checkbox";
import type { GateIssue } from "@/lib/semantic-draft/checks/gate-types";
import type { DimensionEdit } from "@/lib/semantic-draft/contract/dimension-input";
import { DimensionRowForm } from "./dimension-row-form";
import {
  DraftFieldEditingTable,
  type DraftFieldTableProps,
  type DraftFieldColumn,
  type DraftFieldRowEditor,
} from "./draft-field-editing-table";
export type DimensionRowEditor = DraftFieldRowEditor<DimensionEdit>;
type ToggleFilterable = ((edit: DimensionEdit) => void) | undefined;
const fields: readonly DraftFieldColumn<DimensionEdit, ToggleFilterable>[] = [
  {
    key: "name",
    label: "Name",
    render: (edit) => <span className="font-mono">{edit.name}</span>,
  },
  { key: "label", label: "Label", render: (edit) => edit.label || "—" },
  { key: "type", label: "Type", render: (edit) => edit.type },
  {
    key: "column",
    label: "Column",
    render: (edit, readOnly) => (readOnly ? "SQL (read-only)" : edit.field),
    sortValue: (edit) => edit.field,
  },
  {
    key: "filterable",
    label: "Filterable",
    // Queries filter a dimension by its own name; this is the one switch for it.
    render: (edit, readOnly, locked, onToggleFilterable) =>
      onToggleFilterable && !readOnly ? (
        <Checkbox
          aria-label={`${edit.name} filterable`}
          title={
            edit.filterable
              ? "Queries can filter on this dimension. Untick to stop."
              : "Tick to let queries filter on this dimension."
          }
          checked={edit.filterable}
          disabled={locked}
          onChange={() => onToggleFilterable(edit)}
        />
      ) : edit.filterable ? (
        "Yes"
      ) : (
        "No"
      ),
  },
  { key: "groupable", label: "Groupable", render: (edit) => (edit.groupable ? "Yes" : "No") },
];
export function DimensionEditingTable(
  props: DraftFieldTableProps<DimensionEdit> & {
    sourceColumns: readonly { name: string; type: string }[];
    valid: boolean;
    issues?: readonly GateIssue[];
    datasetIndex: number;
    /** Flip one dimension's Filterable setting without opening its editor. */
    onToggleFilterable?: (edit: DimensionEdit) => void;
    onChange: (patch: Partial<DimensionEdit>) => void;
    onApply: () => void;
    onCancel: () => void;
  },
) {
  return (
    <DraftFieldEditingTable
      {...props}
      kind="dimension"
      fields={fields}
      renderContext={props.onToggleFilterable}
      renderEditor={(editor, adding) => (
        <DimensionRowForm
          key={`${props.datasetIndex}:${editor.index}`}
          initial={editor.value}
          adding={adding}
          columns={props.sourceColumns}
          disabled={props.disabled}
          checking={props.checking}
          valid={props.valid}
          issues={props.issues}
          datasetIndex={props.datasetIndex}
          rowIndex={editor.index}
          onChange={props.onChange}
          onApply={props.onApply}
          onCancel={props.onCancel}
        />
      )}
    />
  );
}

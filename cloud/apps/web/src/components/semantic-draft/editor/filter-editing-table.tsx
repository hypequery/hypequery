"use client";
import { InfoTip } from "@/components/ui/info-tip";
import { GeneratedBadge } from "@/components/datasets/data-model-columns";
import type { GateIssue } from "@/lib/semantic-draft/checks/gate-types";
import type { FilterEdit } from "@/lib/semantic-draft/contract/filter-input";
import { formatOperator } from "@/lib/datasets/format";
import {
  DraftFieldEditingTable,
  type DraftFieldTableProps,
  type DraftFieldColumn,
  type DraftFieldRowEditor,
} from "./draft-field-editing-table";
import { FilterRowForm, type FilterSourceField } from "./filter-row-form";
export type FilterRowEditor = DraftFieldRowEditor<FilterEdit>;
type IsGenerated = ((edit: FilterEdit) => boolean) | undefined;
const fields: readonly DraftFieldColumn<FilterEdit, IsGenerated>[] = [
  {
    key: "name",
    label: "Name",
    render: (edit, _readOnly, _locked, isGenerated) => (
      <span className="flex items-center gap-1.5">
        <span className="font-mono">{edit.name}</span>
        {isGenerated?.(edit) ? <GeneratedBadge /> : null}
      </span>
    ),
  },
  { key: "label", label: "Label", render: (edit) => edit.label || "—" },
  { key: "field", label: "Source field", render: (edit) => edit.field },
  {
    key: "operators",
    label: "Operators",
    render: (edit) => edit.operators.map(formatOperator).join(", "),
  },
];
export function FilterEditingTable(
  props: DraftFieldTableProps<FilterEdit> & {
    sourceFields: readonly FilterSourceField[];
    valid: boolean;
    issues?: readonly GateIssue[];
    datasetIndex: number;
    /** Whether a row is the generated filter of a filterable dimension. */
    isGenerated?: (edit: FilterEdit) => boolean;
    onChange: (patch: Partial<FilterEdit>) => void;
    onApply: () => void;
    onCancel: () => void;
  },
) {
  return (
    <DraftFieldEditingTable
      {...props}
      kind="filter"
      fields={fields}
      toolbarStart={
        <>
          {props.toolbarStart}
          <InfoTip about="filters">
            A dimension ticked Filterable can already be filtered by its own name, so it isn&apos;t
            listed here. Add a custom filter to filter on a column that isn&apos;t a dimension, to
            allow only some operators, or to give a filter its own name and description.
          </InfoTip>
        </>
      }
      renderContext={props.isGenerated}
      renderEditor={(editor, adding) => (
        <FilterRowForm
          key={`${props.datasetIndex}:${editor.index}`}
          initial={editor.value}
          adding={adding}
          fields={props.sourceFields}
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

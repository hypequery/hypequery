"use client";
import { DIMENSION_TYPES, type DimensionEdit } from "@/lib/semantic-draft/contract/dimension-input";
import { dimensionIssueField } from "@/lib/semantic-draft/edits/dimension-field-errors";
import { protocolTypeOf } from "@hypequery/onboard-engine/field-type";
import type { GateIssue } from "@/lib/semantic-draft/checks/gate-types";
import { DraftSelectField, DraftTextField, columnSelectOptions } from "./draft-form-fields";
import {
  DraftRowForm,
  useRowChange,
  useRowFocus,
  useRowForm,
  useRowIssues,
} from "./draft-row-form";

export function DimensionRowForm({
  initial,
  adding,
  columns,
  disabled,
  checking,
  valid,
  issues = [],
  datasetIndex,
  rowIndex,
  onChange,
  onApply,
  onCancel,
}: {
  initial: DimensionEdit;
  adding: boolean;
  columns: readonly { name: string; type: string }[];
  disabled: boolean;
  checking: boolean;
  valid: boolean;
  issues?: readonly GateIssue[];
  datasetIndex: number;
  rowIndex: number;
  onChange: (patch: Partial<DimensionEdit>) => void;
  onApply: () => void;
  onCancel: () => void;
}) {
  const form = useRowForm(initial);
  const value = form.watch();
  useRowIssues(
    form,
    issues,
    (issue) => dimensionIssueField(issue, datasetIndex, rowIndex),
    checking,
    "first",
  );
  useRowFocus(form, "name");
  const change = useRowChange(form, onChange);
  const shared = { control: form.control, disabled };
  const canApply = !disabled && !checking && valid;
  return (
    <DraftRowForm
      form={form}
      label={adding ? "Add dimension" : `Edit dimension ${initial.originalName ?? initial.name}`}
      title={adding ? "Add dimension" : "Edit dimension"}
      closeLabel="Close dimension editor"
      canApply={canApply}
      checking={checking}
      loadingText="Validating…"
      onApply={onApply}
      onCancel={onCancel}
    >
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <DraftTextField
          {...shared}
          name="name"
          label="Dimension name"
          title="Name"
          rules={{
            validate: (name) => Boolean(String(name ?? "").trim()) || "Enter a dimension name.",
          }}
          onValue={(name) => change({ name })}
        />
        <DraftTextField
          {...shared}
          name="label"
          label="Dimension label"
          title="Label"
          onValue={(label) => change({ label })}
        />
        <DraftSelectField
          {...shared}
          name="field"
          label="Dimension column"
          title="Column"
          rules={{ required: "Choose a source column." }}
          options={columnSelectOptions(columns, value.field)}
          onValue={(field) => {
            const column = columns.find((item) => item.name === field);
            const type = column && protocolTypeOf(column.type);
            change({ field, ...(type ? { type } : {}) });
          }}
        />
        <DraftSelectField
          {...shared}
          name="type"
          label="Dimension type"
          title="Type"
          options={DIMENSION_TYPES.map((type) => ({ value: type, label: type }))}
          onValue={(type) => change({ type })}
        />
        <DraftTextField
          {...shared}
          name="description"
          label="Dimension description"
          title="Description"
          className="sm:col-span-2"
          onValue={(description) => change({ description })}
        />
        <DraftSelectField
          {...shared}
          name="filterable"
          label="Dimension filterable"
          title="Filterable"
          options={[
            { value: "true", label: "Yes" },
            { value: "false", label: "No" },
          ]}
          onValue={(next) => change({ filterable: next === "true" })}
        />
        <DraftSelectField
          {...shared}
          name="groupable"
          label="Dimension groupable"
          title="Groupable"
          options={[
            { value: "true", label: "Yes" },
            { value: "false", label: "No" },
          ]}
          onValue={(next) => change({ groupable: next === "true" })}
        />
      </div>
    </DraftRowForm>
  );
}

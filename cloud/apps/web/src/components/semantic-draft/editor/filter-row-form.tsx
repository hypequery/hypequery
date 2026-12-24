"use client";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { FormField, FormItem, FormMessage, useFormField } from "@/components/ui/form";
import { filterOperatorsFor, type FilterEdit } from "@/lib/semantic-draft/contract/filter-input";
import { filterIssueField } from "@/lib/semantic-draft/edits/filter-field-errors";
import type { GateIssue } from "@/lib/semantic-draft/checks/gate-types";
import { DraftSelectField, DraftTextField } from "./draft-form-fields";
import {
  DraftRowForm,
  useRowChange,
  useRowFocus,
  useRowForm,
  useRowIssues,
} from "./draft-row-form";
export type FilterSourceField = { name: string; type: string };
const operatorLabels: Record<string, string> = {
  eq: "Equals",
  neq: "Not equal",
  gt: "Greater than",
  gte: "At least",
  lt: "Less than",
  lte: "At most",
  in: "In list",
  notIn: "Not in list",
  between: "Between",
  like: "Like pattern",
  isNull: "Is not set",
  isNotNull: "Is set",
};
function OperatorChoices({
  selected,
  allowed,
  disabled,
  inputRef,
  onChange,
}: {
  selected: readonly string[];
  allowed: readonly string[];
  disabled: boolean;
  inputRef: React.Ref<HTMLInputElement>;
  onChange: (next: string[]) => void;
}) {
  const { error, formMessageId, formItemId } = useFormField();
  const operators = [...new Set([...allowed, ...selected])];
  return (
    <fieldset
      aria-describedby={error ? formMessageId : undefined}
      aria-invalid={Boolean(error)}
      className="space-y-2"
    >
      <legend className="text-base font-medium">Allowed operators</legend>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5">
        {operators.map((operator, index) => (
          <Label
            key={operator}
            htmlFor={`${formItemId}-${operator}`}
            className="flex items-start gap-2 text-base font-normal"
          >
            <Input
              id={`${formItemId}-${operator}`}
              ref={index === 0 ? inputRef : undefined}
              type="checkbox"
              className="size-3.5 shrink-0 cursor-pointer"
              checked={selected.includes(operator)}
              aria-describedby={error ? formMessageId : undefined}
              aria-invalid={Boolean(error)}
              disabled={disabled || (!allowed.includes(operator) && !selected.includes(operator))}
              onChange={(event) =>
                onChange(
                  event.target.checked
                    ? [...selected, operator]
                    : selected.filter((item) => item !== operator),
                )
              }
            />
            <span>
              {operatorLabels[operator] ?? operator} ({operator})
              {!allowed.includes(operator) ? " · not supported" : ""}
            </span>
          </Label>
        ))}
      </div>
      {!operators.length ? (
        <p className="text-base text-text-dim">Choose a supported source field.</p>
      ) : null}
      <FormMessage />
    </fieldset>
  );
}
export function FilterRowForm({
  initial,
  adding,
  fields,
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
  initial: FilterEdit;
  adding: boolean;
  fields: readonly FilterSourceField[];
  disabled: boolean;
  checking: boolean;
  valid: boolean;
  issues?: readonly GateIssue[];
  datasetIndex: number;
  rowIndex: number;
  onChange: (patch: Partial<FilterEdit>) => void;
  onApply: () => void;
  onCancel: () => void;
}) {
  const form = useRowForm(initial);
  const value = form.watch();
  useRowIssues(
    form,
    issues,
    (issue) => filterIssueField(issue, datasetIndex, rowIndex),
    checking,
    "first",
  );
  useRowFocus(form, "label");
  const change = useRowChange(form, onChange);
  const shared = { control: form.control, disabled };
  const canApply = !disabled && !checking && valid;
  const selectedField = fields.find((field) => field.name === value.field);
  return (
    <DraftRowForm
      form={form}
      label={adding ? "Add filter" : `Edit filter ${initial.originalName ?? initial.name}`}
      title={adding ? "Add filter" : "Edit filter"}
      note={
        <p className="text-base text-text-dim">
          Named after its field. Every filterable dimension is filterable with its type&apos;s
          operators without one; this overrides its operators, label and description.
        </p>
      }
      closeLabel="Close filter editor"
      canApply={canApply}
      checking={checking}
      loadingText="Validating…"
      onApply={onApply}
      onCancel={onCancel}
    >
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
        <DraftTextField
          {...shared}
          name="label"
          label="Filter label"
          title="Label"
          onValue={(label) => change({ label })}
        />
        <DraftSelectField
          {...shared}
          name="field"
          label="Filter source field"
          title="Source field"
          rules={{ required: "Choose a source field." }}
          options={[
            { value: "", label: "Choose a source field" },
            ...fields.map((field) => ({
              value: field.name,
              label: `${field.name} · ${field.type}`,
            })),
            ...(value.field && !selectedField ? [{ value: value.field, label: value.field }] : []),
          ]}
          // Filters are named after their field: queries and relationships use that name.
          onValue={(field) => change({ field, name: field })}
        />
        <DraftTextField
          {...shared}
          name="description"
          label="Filter description"
          title="Description"
          className="sm:col-span-2 lg:col-span-3"
          onValue={(description) => change({ description })}
        />
      </div>
      <FormField
        control={form.control}
        name="operators"
        rules={{
          validate: (operators) => operators.length > 0 || "Choose at least one operator.",
        }}
        render={({ field }) => (
          <FormItem>
            <OperatorChoices
              selected={field.value}
              allowed={filterOperatorsFor(selectedField?.type ?? null)}
              disabled={disabled}
              inputRef={field.ref}
              onChange={(operators) => change({ operators })}
            />
          </FormItem>
        )}
      />
    </DraftRowForm>
  );
}

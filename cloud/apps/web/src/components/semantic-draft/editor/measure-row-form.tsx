"use client";
import { useFormContext, type RegisterOptions } from "react-hook-form";
import { FormField, FormItem, FormMessage, useFormField } from "@/components/ui/form";
import { DraftSelectField, DraftTextField, columnSelectOptions } from "./draft-form-fields";
import {
  DraftRowForm,
  useRowChange,
  useRowFocus,
  useRowForm,
  useRowIssues,
} from "./draft-row-form";
import {
  EDITABLE_MEASURE_TYPES,
  percentileLevelOf,
  type MeasureEdit,
} from "@/lib/semantic-draft/contract/measure-input";
import { measureFormField } from "@/lib/semantic-draft/edits/measure-field-errors";
import type { GateIssue } from "@/lib/semantic-draft/checks/gate-types";
import type { MeasureReferences } from "@/lib/semantic-draft/edits/measure-edit";
import {
  formulaText,
  newFormulaNode,
  type FormulaNode,
} from "@/lib/semantic-draft/contract/formula-builder";
import { DerivedMeasureBuilder } from "./derived-measure-builder";

type FieldName = Exclude<keyof MeasureEdit, "originalName">;
const labels: Record<string, string> = {
  count: "Count",
  sum: "Sum",
  countDistinct: "Count distinct",
  avg: "Average",
  min: "Min",
  max: "Max",
  argMax: "Value at maximum (argMax)",
  argMin: "Value at minimum (argMin)",
  percentile: "Percentile",
  stddev: "Standard deviation (sample)",
  variance: "Variance (sample)",
  derived: "Derived",
};
/** Kinds that read another measure, so they have no column to choose. */
const KEEPS_DEFINITION = new Set<string>(["window", "shift", "nested", "total"]);
type Change = (patch: Partial<MeasureEdit>, expression?: FormulaNode) => void;
type FieldProps = {
  name: FieldName;
  label: string;
  disabled: boolean;
  change: Change;
  className?: string;
  rules?: RegisterOptions<MeasureEdit, FieldName>;
};
function TextField({
  name,
  label,
  disabled,
  change,
  rules,
  inputMode,
  placeholder,
  hint,
}: FieldProps & { inputMode?: "decimal" | "numeric"; placeholder?: string; hint?: string }) {
  const { control } = useFormContext<MeasureEdit>();
  return (
    <DraftTextField
      control={control}
      name={name}
      label={label}
      title={label.replace(/^Measure (.)/, (_, first: string) => first.toUpperCase())}
      disabled={disabled}
      rules={rules}
      inputMode={inputMode}
      placeholder={placeholder}
      hint={hint}
      onValue={(value) => change({ [name]: name === "currency" ? value.toUpperCase() : value })}
    />
  );
}
function SelectField({
  name,
  label,
  disabled,
  change,
  rules,
  className,
  options,
  select,
}: FieldProps & { options: { value: string; label: string }[]; select?: (value: string) => void }) {
  const { control } = useFormContext<MeasureEdit>();
  return (
    <DraftSelectField
      control={control}
      name={name}
      label={label}
      title={label.replace(/^Measure (.)/, (_, first: string) => first.toUpperCase())}
      disabled={disabled}
      rules={rules}
      className={className}
      options={options}
      onValue={(value) => (select ? select(value) : change({ [name]: value }))}
    />
  );
}

function FormulaField({
  expression,
  formula,
  measures,
  disabled,
  checking,
  inputRef,
  change,
}: {
  expression: FormulaNode | null;
  formula: string;
  measures: readonly { name: string; label: string }[];
  disabled: boolean;
  checking: boolean;
  inputRef: React.Ref<HTMLButtonElement>;
  change: Change;
}) {
  const { error, formMessageId } = useFormField();
  return (
    <fieldset aria-describedby={error ? formMessageId : undefined} className="min-w-0 space-y-1">
      <legend className="text-base font-medium">Expression</legend>
      <DerivedMeasureBuilder
        node={expression}
        formula={formula}
        measures={[...measures]}
        disabled={disabled}
        checking={checking}
        invalid={Boolean(error)}
        inputRef={inputRef}
        describedBy={error ? formMessageId : undefined}
        onChange={(node) => change({ formula: formulaText(node) }, node)}
      />
      <FormMessage />
    </fieldset>
  );
}

export function MeasureRowForm({
  initial,
  adding,
  measures,
  columnNames,
  disabled,
  checking,
  valid,
  issues = [],
  datasetIndex,
  rowIndex,
  expression,
  references,
  onChange,
  onApply,
  onCancel,
}: {
  initial: MeasureEdit;
  adding: boolean;
  measures: readonly { name: string; label: string }[];
  columnNames: readonly string[];
  disabled: boolean;
  checking: boolean;
  valid: boolean;
  issues?: readonly GateIssue[];
  datasetIndex: number;
  rowIndex: number;
  expression: FormulaNode | null;
  references?: MeasureReferences;
  onChange: Change;
  onApply: () => void;
  onCancel: () => void;
}) {
  const form = useRowForm(initial);
  const value = form.watch();
  useRowIssues(
    form,
    issues,
    (issue) => measureFormField(issue, datasetIndex, rowIndex),
    checking,
    "merge",
  );
  useRowFocus(form, "name");
  const change: Change = useRowChange(form, onChange);
  const shared = { disabled, change };
  const columnOptions = (current: string) =>
    columnSelectOptions(
      columnNames.map((name) => ({ name })),
      current,
    );
  const canApply = !disabled && !checking && valid;
  return (
    <DraftRowForm
      form={form}
      label={adding ? "Add measure" : `Edit ${initial.originalName ?? initial.name}`}
      title={adding ? "Add measure" : "Edit measure"}
      closeLabel="Close measure editor"
      canApply={canApply}
      checking={checking}
      loadingText="Checking…"
      submitting={form.formState.isSubmitting}
      status={
        <p role="status" className="text-base text-text-dim">
          {checking
            ? "Checking…"
            : valid
              ? `Valid${references ? ` · uses ${[...references.measures, ...references.columns].join(", ") || "no references"}` : ""}`
              : "Resolve validation errors before applying."}
        </p>
      }
      onApply={onApply}
      onCancel={onCancel}
    >
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <TextField
          {...shared}
          name="name"
          label="Measure name"
          rules={{ validate: (name) => Boolean(name?.trim()) || "Enter a measure name." }}
        />
        <TextField {...shared} name="label" label="Measure label" />
        <SelectField
          {...shared}
          name="type"
          label="Measure type"
          options={[...new Set([...EDITABLE_MEASURE_TYPES, value.type])].map((type) => ({
            value: type,
            label: labels[type] ?? type,
          }))}
          select={(type) => {
            if (type === "derived" && value.type !== "derived") {
              const node = expression ?? newFormulaNode("measure", measures[0]?.name ?? "");
              change({ type, formula: formulaText(node) }, node);
            } else change({ type });
          }}
        />
        <SelectField
          {...shared}
          name="format"
          label="Measure format"
          options={[...new Set(["", "number", "currency", "percent", value.format])].map(
            (format) => ({ value: format, label: format || "Default" }),
          )}
        />
      </div>
      {value.type === "derived" ? (
        <FormField
          control={form.control}
          name="formula"
          render={({ field }) => (
            <FormItem className="min-w-0 space-y-1">
              <FormulaField
                expression={expression}
                formula={field.value}
                measures={measures}
                disabled={disabled}
                checking={checking}
                inputRef={field.ref}
                change={change}
              />
            </FormItem>
          )}
        />
      ) : KEEPS_DEFINITION.has(value.type) ? null : (
        <SelectField
          {...shared}
          name="field"
          label="Measure column"
          className="max-w-xs"
          rules={{ required: "Choose a column." }}
          options={columnOptions(value.field)}
        />
      )}
      {value.type === "argMax" || value.type === "argMin" ? (
        <SelectField
          {...shared}
          name="argField"
          label="Selection column"
          className="max-w-xs"
          rules={{ required: "Choose a selection column." }}
          options={columnOptions(value.argField ?? "")}
        />
      ) : null}
      {value.type === "percentile" ? (
        <TextField
          {...shared}
          name="level"
          label="Percentile level"
          inputMode="decimal"
          placeholder="0.95"
          hint="0.5 is the median; 0.95 is the 95th percentile."
          rules={{
            validate: (level) =>
              percentileLevelOf(level) !== null ||
              "Choose a percentile level from 0 to 1 (0.5 is the median).",
          }}
        />
      ) : null}
      <div className="grid gap-3 sm:grid-cols-2">
        <TextField {...shared} name="description" label="Measure description" />
        {value.format === "currency" ? (
          <TextField {...shared} name="currency" label="Measure currency" placeholder="EUR" />
        ) : null}
      </div>
    </DraftRowForm>
  );
}

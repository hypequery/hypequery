import type { GateIssue } from "../checks/gate-types";
import type { MeasureEdit } from "../contract/measure-input";
import { itemIssueField, sameNamed } from "./item-field-errors";

const FIELDS: Record<string, string> = {
  ...sameNamed(
    "name",
    "label",
    "description",
    "aggregation",
    "format",
    "currency",
    "field",
    "argField",
    "level",
    "expression",
  ),
  uses: "expression",
};

/** Keep issues from other rows/datasets visible while placing editable errors beside their controls. */
export function measureIssueField(issue: GateIssue, dataset: number, row: number): string | null {
  return itemIssueField(issue, { dataset, items: "measures", row }, FIELDS);
}

/** Server keys the measure editor names differently. */
const FORM_ALIASES: Record<string, Exclude<keyof MeasureEdit, "originalName">> = {
  aggregation: "type",
  expression: "formula",
};

/** The measure editor's own field for an issue, or null when it stays in the summary. */
export function measureFormField(
  issue: GateIssue,
  dataset: number,
  row: number,
): Exclude<keyof MeasureEdit, "originalName"> | null {
  const field = measureIssueField(issue, dataset, row);
  return field === null
    ? null
    : (FORM_ALIASES[field] ?? (field as Exclude<keyof MeasureEdit, "originalName">));
}

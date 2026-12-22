import type { GateIssue } from "../checks/gate-types";
import type { FilterEdit } from "../contract/filter-input";
import { itemIssueField, sameNamed } from "./item-field-errors";

type Field = Exclude<keyof FilterEdit, "originalName">;
const FIELDS = sameNamed<Field>("name", "field", "operators", "label", "description");
export function filterIssueField(issue: GateIssue, dataset: number, row: number): Field | null {
  return itemIssueField(issue, { dataset, items: "filters", row }, FIELDS);
}

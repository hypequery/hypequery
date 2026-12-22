import type { GateIssue } from "../checks/gate-types";
import type { DimensionEdit } from "../contract/dimension-input";
import { itemIssueField, sameNamed } from "./item-field-errors";

type Field = Exclude<keyof DimensionEdit, "originalName">;
const FIELDS: Record<string, Field> = {
  ...sameNamed<Field>("name", "type", "label", "description", "filterable", "groupable"),
  source: "field",
};
export function dimensionIssueField(issue: GateIssue, dataset: number, row: number): Field | null {
  return itemIssueField(issue, { dataset, items: "dimensions", row }, FIELDS);
}

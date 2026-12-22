import type { DraftMergeConflict, DraftMergeValue } from "./merge";

const labels: Record<string, string> = {
  name: "Name",
  label: "Label",
  description: "Description",
  aggregation: "Aggregation",
  field: "Source column",
  argField: "Selection column",
  format: "Format",
  filters: "Filters",
  synonyms: "Synonyms",
  expression: "Expression",
  tenant: "Tenant",
  endpoint: "API",
  roles: "Roles",
  scopes: "Scopes",
  source: "Source",
  limits: "Limits",
  defaults: "Defaults",
  timeField: "Time field",
  countDistinct: "Count distinct",
  argMax: "Value at maximum",
  argMin: "Value at minimum",
  avg: "Average",
  sum: "Sum",
  count: "Count",
  number: "Number",
};
export const conflictPropertyLabel = (key: string) =>
  labels[key] ?? key.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/^./, (c) => c.toUpperCase());
const record = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

export function sameConflictValue(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  if (Array.isArray(left) && Array.isArray(right))
    return left.length === right.length && left.every((v, i) => sameConflictValue(v, right[i]));
  if (record(left) && record(right))
    return (
      Object.keys(left).length === Object.keys(right).length &&
      Object.keys(left).every(
        (key) => Object.hasOwn(right, key) && sameConflictValue(left[key], right[key]),
      )
    );
  return false;
}
export function conflictLocation(conflict: DraftMergeConflict) {
  const path = conflict.path;
  const title =
    path[0] === "datasets"
      ? [path[1], path.length >= 4 ? path[3] : undefined].filter(Boolean).join(".") || "Data model"
      : "Data model";
  const kinds: Record<string, string> = {
    measures: "Measure",
    dimensions: "Dimension",
    filters: "Filter",
    relationships: "Relationship",
  };
  const kind = path.length >= 4 ? (kinds[path[2]!] ?? "Dataset") : "Dataset";
  const property = path
    .slice(path.length >= 4 ? 4 : 2)
    .map(conflictPropertyLabel)
    .join(" › ");
  return { title, kind, property };
}
export function conflictChange(base: DraftMergeValue, side: DraftMergeValue) {
  if (!side.present) return "removed" as const;
  if (!base.present) return "added" as const;
  return sameConflictValue(base.value, side.value) ? ("unchanged" as const) : ("modified" as const);
}

type Leaf = { label: string; value: unknown; text: string };
function text(value: unknown, key: string): string {
  if (value === null) return "Not set";
  if (value === undefined) return "—";
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (Array.isArray(value))
    return value.length ? value.map((v) => text(v, key)).join(", ") : "None";
  const result = String(value);
  return ["aggregation", "format", "type"].includes(key)
    ? conflictPropertyLabel(result)
    : result || "Empty";
}
/** Flatten nested model settings into readable properties, never raw JSON. */
function leaves(snapshot: DraftMergeValue, fallback: string) {
  const result = new Map<string, Leaf>();
  if (!snapshot.present) return result;
  function visit(value: unknown, path: string[]) {
    if (record(value) && Object.keys(value).length) {
      for (const [key, child] of Object.entries(value)) visit(child, [...path, key]);
      return;
    }
    if (Array.isArray(value) && value.some((item) => record(item) || Array.isArray(item))) {
      value.forEach((item, index) =>
        visit(item, [
          ...path,
          record(item) && typeof item.name === "string" ? item.name : `Item ${index + 1}`,
        ]),
      );
      return;
    }
    const label = path.length ? path.map(conflictPropertyLabel).join(" › ") : fallback;
    result.set(JSON.stringify(path), {
      label,
      value,
      text: record(value) ? "None" : text(value, path.at(-1) ?? fallback.toLowerCase()),
    });
  }
  visit(snapshot.value, []);
  return result;
}
export function conflictComparisonRows(conflict: DraftMergeConflict) {
  const location = conflictLocation(conflict);
  const fallback = location.property || "Value";
  const base = leaves(conflict.base, fallback),
    draft = leaves(conflict.draft, fallback),
    published = leaves(conflict.published, fallback);
  return [...new Set([...base.keys(), ...draft.keys(), ...published.keys()])].map((key) => ({
    key,
    label: (base.get(key) ?? draft.get(key) ?? published.get(key))!.label,
    base: base.get(key),
    draft: draft.get(key),
    published: published.get(key),
  }));
}
export type ConflictComparisonRow = ReturnType<typeof conflictComparisonRows>[number];
export function conflictRowChange(row: ConflictComparisonRow, side: "draft" | "published") {
  if (!row[side]) return row.base ? ("removed" as const) : ("unchanged" as const);
  if (!row.base) return "added" as const;
  return sameConflictValue(row.base.value, row[side].value)
    ? ("unchanged" as const)
    : ("modified" as const);
}

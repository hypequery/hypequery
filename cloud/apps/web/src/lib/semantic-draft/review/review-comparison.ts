import type { ProtocolDeploymentContractAnyVersion } from "@hypequery/protocol";
import { upgradeContract2To3 } from "@/lib/contracts";
import type { ItemChange } from "./diff";

type RecordValue = Record<string, unknown>;
const collections = {
  dimension: "dimensions",
  measure: "measures",
  filter: "allowedFilters",
  relationship: "relationships",
} as const;

export function reviewedItem(contract: ProtocolDeploymentContractAnyVersion, change: ItemChange) {
  const dataset = upgradeContract2To3(contract).datasets.find(
    (item) => item.name === change.dataset,
  );
  if (!dataset || change.item === "dataset") return dataset;
  return dataset[collections[change.item]].find((item) => item.name === change.name);
}

function properties(input: unknown): RecordValue {
  if (!input || typeof input !== "object") return {};
  const result: RecordValue = {};
  for (const [key, value] of Object.entries(input)) {
    if (
      ["endpoint", "limits", "defaults", "freshness"].includes(key) &&
      value &&
      typeof value === "object"
    ) {
      for (const [field, nested] of Object.entries(value)) result[`${key}.${field}`] = nested;
    } else result[key] = value;
  }
  return result;
}

/** Include context for modified items and full details for additions/removals. */
export function comparisonRows(
  before: ProtocolDeploymentContractAnyVersion,
  after: ProtocolDeploymentContractAnyVersion,
  change: ItemChange,
) {
  const left = properties(reviewedItem(before, change));
  const right = properties(reviewedItem(after, change));
  const changed = new Set(change.fields.map((field) => field.field));
  return [...new Set([...Object.keys(left), ...Object.keys(right)])]
    .filter(
      (field) =>
        change.item !== "dataset" ||
        change.change !== "modified" ||
        !new Set<string>(Object.values(collections)).has(field),
    )
    .map((field) => ({
      field,
      before: left[field],
      after: right[field],
      changed: change.change !== "modified" || changed.has(field),
    }));
}

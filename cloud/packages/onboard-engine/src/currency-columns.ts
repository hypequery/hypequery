import type { ProtocolDeploymentContractAnyVersion } from "@hypequery/protocol";
import {
  protocolTypeOf,
  resolveFieldColumn,
  type DiscoveredColumn,
  type DiscoveredSchema,
} from "./introspection";
import { nameParts } from "./name-parts";

/** The column a tenant-scoped dataset is filtered on (its tenant key, else the endpoint's). */
export function tenantKeyColumn(dataset: ProtocolDeploymentContractAnyVersion["datasets"][number]) {
  if (dataset.tenant.kind === "required") return resolveFieldColumn(dataset, dataset.tenant.field);
  return dataset.endpoint?.tenant.kind === "required" ? dataset.endpoint.tenant.column : undefined;
}

/** ISO 4217 codes the runtime knows, or any three capitals where it can't list them. */
const ISO_4217: ReadonlySet<string> | null = (() => {
  try {
    return new Set(Intl.supportedValuesOf("currency"));
  } catch {
    return null;
  }
})();

export const isCurrencyCode = (value: string) =>
  /^[A-Z]{3}$/.test(value) && (!ISO_4217 || ISO_4217.has(value));

type Counted = { readonly value: string | null; readonly rows: number };

/** Whether nearly all populated sampled rows hold currency codes (EUR, USD, …). */
export function currencyValues(values: readonly Counted[]) {
  const populated = values.filter((item) => item.value !== null && item.value.trim() !== "");
  const total = populated.reduce((sum, item) => sum + item.rows, 0);
  const codes = populated
    .filter((item) => isCurrencyCode(item.value!))
    .reduce((sum, item) => sum + item.rows, 0);
  return total > 0 && codes / total >= 0.9;
}

/** A column named as a currency: `currency`, `currency_code`, `billing_currency`. */
export const currencyName = (name: string) => nameParts(name).includes("currency");

/**
 * Values the app already sampled for a column: the column check's dictionary or
 * unit groups first, else discovery's few example values (one row each).
 */
export function sampledValues(
  schema: DiscoveredSchema,
  table: string,
  column: DiscoveredColumn,
): Counted[] {
  const observed = (schema.columnSemantics?.observations ?? []).find(
    (item) =>
      item.table === table &&
      item.column === column.name &&
      (item.check === "dictionary" || item.check === "M3") &&
      item.groups.length > 0,
  );
  if (observed) return observed.groups;
  return (column.stats?.samples ?? []).map((value) => ({ value, rows: 1 }));
}

/** A string column whose name or sampled values say it holds currency codes. */
export function currencyColumn(
  column: DiscoveredColumn,
  values: readonly Counted[] = (column.stats?.samples ?? []).map((value) => ({ value, rows: 1 })),
) {
  if (!column.supported || protocolTypeOf(column.type) !== "string") return false;
  return currencyName(column.name) || currencyValues(values);
}

/** The distinct currency codes seen in a column's sample, most rows first. */
export const currencyCodes = (values: readonly Counted[]) => [
  ...new Set(
    [...values]
      .sort((a, b) => b.rows - a.rows)
      .flatMap((item) => (item.value && isCurrencyCode(item.value) ? [item.value] : [])),
  ),
];

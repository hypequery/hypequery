import { protocolTypeOf } from "@hypequery/onboard-engine/field-type";
import type { DiscoveredSchema } from "@hypequery/onboard-engine/introspection";
import { upgradeContract2To3, type AnyContract, type DraftContract } from "@/lib/contracts";
import { CUSTOMER_COLUMNS } from "../evidence/customer-scope";
import { editDataset, replaceDataset } from "../tools/dataset-tool-edits";

/** A customer is named by a string or a number, so only such a column can hold one. */
const KEY_TYPES: ReadonlySet<string> = new Set(["string", "number"]);

/** The columns that could name a dataset's customer, those named like one first. */
export function customerColumnOptions(schema: DiscoveredSchema, source: string | null): string[] {
  const columns = schema.tables.find((table) => table.name === source)?.columns ?? [];
  const names = columns
    .filter((column) => column.supported && KEY_TYPES.has(protocolTypeOf(column.type) ?? ""))
    .map((column) => column.name);
  const likely = (name: string) => CUSTOMER_COLUMNS.has(name.toLowerCase());
  return [...names.filter(likely), ...names.filter((name) => !likely(name))];
}

/**
 * The draft with `name` scoped by `column`, or shared with every customer when
 * null: the edit the assistant's `set_access` makes. A string says why it can't.
 */
export function setCustomerColumn(
  current: AnyContract,
  schema: DiscoveredSchema,
  name: string,
  column: string | null,
): DraftContract | string {
  const contract = upgradeContract2To3(current);
  const dataset = contract.datasets.find((item) => item.name === name);
  if (!dataset) return `There is no dataset called ${name}.`;
  const next = editDataset(
    "set_access",
    { dataset: name, tenant_column: column },
    dataset,
    contract,
    schema,
  );
  return typeof next === "string" ? next : replaceDataset(contract, name, next);
}

import type { ProtocolDeploymentContractAnyVersion } from "@hypequery/protocol";
import type { DiscoveredSchema } from "@hypequery/onboard-engine/introspection";
import type { NumberFinding } from "./number-findings";

type Dataset = ProtocolDeploymentContractAnyVersion["datasets"][number];

/** Column names that say a row belongs to one customer of the member's product. */
export const CUSTOMER_COLUMNS: ReadonlySet<string> = new Set([
  "tenant_id",
  "org_id",
  "organization_id",
  "organisation_id",
  "account_id",
  "customer_id",
  "workspace_id",
  "company_id",
]);

/** Requests to this dataset must name a customer and see only that customer's rows. */
export const customerScoped = (dataset: Dataset) =>
  dataset.tenant.kind === "required" || dataset.endpoint?.tenant.kind === "required";

const list = (names: readonly string[]) =>
  names.length <= 2 ? names.join(" and ") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;

/**
 * When several datasets share a customer column (`tenant_id`, `org_id`…), the
 * data almost certainly belongs to many customers, yet new datasets start
 * unscoped: any API key reads every customer's rows. Setup asks once whether
 * each customer should only see their own, and scopes them on yes.
 */
export function customerScopeFinding(
  schema: DiscoveredSchema,
  contract: ProtocolDeploymentContractAnyVersion,
  /** The business profile already records a choice naming `table.column`. */
  named: (table: string, column: string) => boolean,
): NumberFinding | null {
  const columnOf = (dataset: Dataset) =>
    schema.tables
      .find((table) => table.name === dataset.source)
      ?.columns.find((column) => CUSTOMER_COLUMNS.has(column.name.toLowerCase()))?.name;
  const withColumn = contract.datasets.flatMap((dataset) => {
    const column = columnOf(dataset);
    return column ? [{ dataset, column }] : [];
  });
  if (withColumn.length < 2) return null;
  // The most shared name is the customer key, e.g. tenant_id over a stray account_id.
  const counts = new Map<string, number>();
  for (const item of withColumn) counts.set(item.column, (counts.get(item.column) ?? 0) + 1);
  const column = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]![0];
  const unscoped = withColumn
    .filter((item) => item.column === column && !customerScoped(item.dataset))
    .map((item) => item.dataset);
  if (!unscoped.length) return null;
  const names = unscoped.map((dataset) => String(dataset.name));
  const table = String(unscoped[0]!.source);
  const measures = unscoped.flatMap((dataset) =>
    dataset.measures.map((measure) => `${dataset.name}.${measure.name}`),
  );
  return {
    id: `customer-scope:${column}`,
    kind: "customer-scope",
    table,
    column,
    measures,
    summary: `Rows in ${names.length} datasets belong to one customer each (\`${column}\`), but any API key can read every customer's rows.`,
    effect: `Scoping makes each request name one customer and returns only that customer's rows: ${list(names)}.`,
    ask: {
      question: `Should each customer only see their own rows (by \`${column}\`)?`,
      options: ["Scope to each customer", "Leave as is"],
      recommended: "Scope to each customer",
      explains: {
        "Scope to each customer": `Every request must name a customer (an API key bound to one, or your backend sending its ID), and only rows where ${column} matches come back.`,
        "Leave as is": "Any API key can read every customer's rows; fine for internal data only.",
      },
    },
    fix: {
      label: "Scope to each customer",
      request: `Each customer must only see their own rows. Without asking, call set_access with tenant_column ${column} on ${list(names)}, keeping their roles, scopes and limits.`,
    },
    addressed: named(table, column),
  };
}

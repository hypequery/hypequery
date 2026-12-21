import { resolveFieldColumn, type DiscoveredSchema } from "./introspection";
import { literal, quote, quoteTableName } from "./measure-check-sql";
import { failureCause } from "./measure-check-compare";
import { NoVerifierError, type Dataset, type VerificationQuery } from "./measure-check-types";
import { tableSourceOf } from "./table-source";

/**
 * Where a tenant-scoped dataset's checks run: inside one sampled tenant, with
 * the executor's filter (`column = tenant`) on the dataset's own rows. Unset
 * when the dataset is not tenant-scoped.
 */
export type TenantScope =
  | {
      readonly column: string;
      readonly predicate: string;
      /** The sampled tenant: a join target that is tenant-scoped is filtered to it too. */
      readonly tenant: string;
    }
  | { readonly skip: string; readonly noVerifier: boolean };

/** Every API request is filtered to one tenant. Optional tenancy also answers globally. */
export function tenantScoped(dataset: Dataset) {
  return dataset.tenant.kind === "required" || dataset.endpoint?.tenant.kind === "required";
}

/** The column the executor filters: the dataset's tenant key, else the endpoint's column. */
function tenantColumn(dataset: Dataset): string {
  const column =
    dataset.tenant.kind === "required"
      ? resolveFieldColumn(dataset, dataset.tenant.field)
      : dataset.endpoint?.tenant.kind === "required" && dataset.endpoint.tenant.column;
  if (!column) throw new NoVerifierError("The tenant key needs a plain column to check within.");
  quote(column);
  return column;
}

/**
 * The executor's tenant filter on a dataset's own rows (`column = tenant`), cast to the
 * column's type as a typed request parameter would be, so the index applies.
 */
export function tenantPredicate(schema: DiscoveredSchema, dataset: Dataset, tenant: string) {
  const column = tenantColumn(dataset);
  const type = schema.tables
    .find((table) => table.name === dataset.source)
    ?.columns.find((item) => item.name === column)?.type;
  if (!type) throw new NoVerifierError("The tenant column was not discovered.");
  return `${quote(column)} = CAST(${literal(tenant)}, ${literal(type)})`;
}

/** Rows read to choose a tenant: the busiest tenant among the first rows the app reads. */
const TENANT_SAMPLE_ROWS = 10_000;

/**
 * Picks the tenant each tenant-scoped dataset is checked in, one query per
 * source table. A busier tenant gives the independent routes more to compare.
 */
export async function sampleTenants(
  schema: DiscoveredSchema,
  datasets: readonly Dataset[],
  query: VerificationQuery,
  /**
   * Only rows a measure counts, by dataset: re-checking a measure whose
   * tenant held none of them picks a tenant that does.
   */
  counted: ReadonlyMap<string, string> = new Map(),
): Promise<Map<string, TenantScope>> {
  const scopes = new Map<string, TenantScope>();
  const picked = new Map<string, Promise<string | null>>();
  for (const dataset of datasets.filter(tenantScoped)) {
    try {
      const column = tenantColumn(dataset);
      const source = tableSourceOf(dataset);
      if (source === undefined)
        throw new NoVerifierError("SQL-sourced datasets are not checked during onboarding yet.");
      const discovered = schema.tables
        .find((table) => table.name === source)
        ?.columns.some((item) => item.name === column);
      if (!discovered) throw new NoVerifierError("The tenant column was not discovered.");
      const where = counted.get(dataset.name);
      const key = `${source}.${column}${where ? `\n${where}` : ""}`;
      if (!picked.has(key))
        picked.set(
          key,
          query(
            `SELECT toString(c) AS tenant FROM (SELECT ${quote(column)} AS c FROM ${quoteTableName(source)}${where ? ` WHERE ${where}` : ""} LIMIT ${TENANT_SAMPLE_ROWS}) WHERE isNotNull(c) AND toString(c) != '' GROUP BY tenant ORDER BY count() DESC, tenant LIMIT 1 FORMAT JSONEachRow`,
          ).then((body) =>
            body.trim() ? String((JSON.parse(body.trim()) as { tenant: unknown }).tenant) : null,
          ),
        );
      const tenant = await picked.get(key)!;
      if (tenant === null)
        throw new NoVerifierError("The source has no tenant values to check within.");
      scopes.set(dataset.name, {
        column,
        predicate: tenantPredicate(schema, dataset, tenant),
        tenant,
      });
    } catch (error) {
      scopes.set(dataset.name, {
        skip:
          error instanceof NoVerifierError
            ? error.message
            : // The query failed this time (it ran in ClickHouse): the next run picks again.
              `No tenant could be picked to check within: ${failureCause(error)}. This cell is unverified.`,
        noVerifier: error instanceof NoVerifierError,
      });
    }
  }
  return scopes;
}

/**
 * S1: every row the measure counts belongs to a tenant. A row with no tenant
 * value is in no tenant's numbers, so per-tenant totals would not add up.
 */
export function tenantCoverageSql(column: string, rows: string, sampleWith = "") {
  const tenant = quote(column);
  return `${sampleWith ? `${sampleWith} ` : ""}SELECT toString(countIf(isNull(${tenant}) OR toString(${tenant}) = '')) AS outside, toString(count()) AS rows, ${sampleWith ? "toUInt8(hq_all)" : "1"} AS complete FROM ${rows} FORMAT JSONEachRow`;
}

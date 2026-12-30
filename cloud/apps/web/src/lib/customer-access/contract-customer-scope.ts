import type { ProtocolDeploymentContractAnyVersion } from "@hypequery/protocol";
import { CUSTOMER_COLUMNS, customerScoped } from "../semantic-draft/evidence/customer-scope";
import { datasetAllowedFilters } from "@/lib/contracts";
import type { SharedDatasetChoices } from "./shared-dataset-choices";

export type { SharedDatasetChoices } from "./shared-dataset-choices";

type Dataset = ProtocolDeploymentContractAnyVersion["datasets"][number];

/** A scan's tables and their columns, as far as finding a customer column needs. */
export type ScannedTables = {
  readonly tables: readonly {
    readonly name: string;
    readonly columns: readonly { readonly name: string }[];
  }[];
};

export type DatasetCustomerScope = {
  readonly dataset: string;
  /** Each request must name a customer and sees only that customer's rows. */
  readonly scoped: boolean;
  /** The column it is scoped by, when the contract names one. */
  readonly scopedBy: string | null;
  /**
   * A customer column the dataset exposes, or its table has, without being
   * scoped by it, or, with `via`, the key that links its rows to a scoped dataset.
   */
  readonly candidate: string | null;
  /**
   * The scoped dataset its rows belong to, when it has no customer column of its
   * own (e.g. topics → projects by project_id): every customer reads every row.
   */
  readonly via: { readonly dataset: string; readonly customerColumn: string | null } | null;
  /** A member confirmed it's shared on purpose (for this candidate column). */
  readonly shared: boolean;
};

const fieldColumn = (field: string) => field.slice(field.lastIndexOf(".") + 1);

/** Every column the dataset exposes by name: dimensions, measure fields and filter fields. */
const columnsOf = (dataset: Dataset) => [
  ...dataset.dimensions.map((dimension) =>
    dimension.source.kind === "column" ? dimension.source.column : String(dimension.name),
  ),
  ...dataset.measures.flatMap((measure) =>
    "field" in measure ? [fieldColumn(String(measure.field))] : [],
  ),
  ...datasetAllowedFilters(dataset).map((filter) => fieldColumn(String(filter.field))),
];

/** Every column of the dataset's own table, exposed or not; none without a scan. */
const tableColumnsOf = (dataset: Dataset, scanned: ScannedTables | null) =>
  scanned?.tables
    .find((table) => table.name === dataset.source)
    ?.columns.map((column) => column.name) ?? [];

/** The column a scoped dataset filters by, from the dataset or its endpoint policy. */
export function scopedByColumn(dataset: Dataset): string | null {
  if (dataset.tenant.kind === "required") return dataset.tenant.field;
  if (dataset.endpoint?.tenant.kind === "required") return dataset.endpoint.tenant.column ?? null;
  return null;
}

/**
 * The scoped dataset an unscoped one belongs to: a belongsTo or hasOne link,
 * directly or through other such datasets, to a dataset scoped by customer.
 * Its rows are customers' rows even though it has no customer column itself.
 */
function customerLink(
  dataset: Dataset,
  byName: ReadonlyMap<string, Dataset>,
  seen: ReadonlySet<string> = new Set(),
): { readonly key: string; readonly dataset: Dataset } | null {
  const relationships = "relationships" in dataset ? (dataset.relationships ?? []) : [];
  const visited = new Set([...seen, String(dataset.name)]);
  for (const relationship of relationships) {
    if (relationship.kind === "hasMany") continue;
    const target = byName.get(String(relationship.target));
    if (!target || visited.has(String(target.name))) continue;
    if (customerScoped(target) || customerLink(target, byName, visited)) {
      return { key: fieldColumn(String(relationship.from)), dataset: target };
    }
  }
  return null;
}

/**
 * Each published dataset's customer scope. Code projects never see the setup
 * question, so a dataset with a customer column and no tenant key is flagged
 * until it is scoped in code or a member confirms it's shared on purpose.
 *
 * `scanned` finds a customer column the dataset leaves out: its rows are still
 * every customer's. Null for a project whose tables were never scanned, where
 * only the columns the contract names can be checked.
 */
export function contractCustomerScope(
  contract: ProtocolDeploymentContractAnyVersion,
  shared: SharedDatasetChoices | null,
  scanned: ScannedTables | null,
): DatasetCustomerScope[] {
  const byName = new Map(contract.datasets.map((dataset) => [String(dataset.name), dataset]));
  return contract.datasets
    .filter((dataset) => dataset.endpoint !== undefined)
    .map((dataset) => {
      const name = String(dataset.name);
      const scoped = customerScoped(dataset);
      const column = scoped
        ? null
        : ([...columnsOf(dataset), ...tableColumnsOf(dataset, scanned)].find((column) =>
            CUSTOMER_COLUMNS.has(column.toLowerCase()),
          ) ?? null);
      // No customer column of its own: its rows may still be customers' through a link.
      const link = scoped || column ? null : customerLink(dataset, byName);
      const candidate = column ?? link?.key ?? null;
      return {
        dataset: name,
        scoped,
        scopedBy: scoped ? scopedByColumn(dataset) : null,
        candidate,
        via: link
          ? { dataset: String(link.dataset.name), customerColumn: scopedByColumn(link.dataset) }
          : null,
        shared: candidate !== null && shared?.[name]?.column === candidate,
      };
    });
}

/** Flagged datasets nobody has settled yet. */
export const unsettledCustomerScope = (scopes: readonly DatasetCustomerScope[]) =>
  scopes.filter((scope) => scope.candidate !== null && !scope.shared);

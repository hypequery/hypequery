import type { ProtocolDeploymentContractAnyVersion } from "@hypequery/protocol";
import { NULL_CHECK_OPERATORS, SHARED_FILTER_OPERATORS } from "@/lib/analyses/document";
import {
  datasetFilterCapabilities,
  effectiveFilters,
  type ContractFilterCapability,
} from "@/lib/analyses/filter-capabilities";
import type {
  DashboardDatasetFilters,
  DashboardFilterOption,
} from "@hypequery/embed/internal/dashboard-lib/filter-catalog";
import type { SharedFilterOperator } from "./tile-query";

export type { DashboardDatasetFilters, DashboardFilterOption };

/** The filters a dashboard can share, as the live contract's datasets declare them. */

const SHARED_OPERATORS: readonly SharedFilterOperator[] = [
  ...SHARED_FILTER_OPERATORS,
  ...NULL_CHECK_OPERATORS,
];

type ContractDataset = ProtocolDeploymentContractAnyVersion["datasets"][number];
export { effectiveFilters } from "@/lib/analyses/filter-capabilities";

/**
 * A filter's field as a dimension: a local one, or one hop through a
 * relationship (`customer.segment`), so a filter on a joined field still
 * knows its type and can list its values. A joined one reads with its
 * relationship, as the tile editor's fields do: "Name (customer)".
 */
function dimensionOf(
  deployment: ProtocolDeploymentContractAnyVersion,
  dataset: ContractDataset,
  field: string,
) {
  const local = dataset.dimensions.find((item) => String(item.name) === field);
  if (local) return { dimension: local, name: String(local.name) };
  const [relationshipName, name, ...rest] = field.split(".");
  if (!name || rest.length) return null;
  const relationship = dataset.relationships.find((item) => String(item.name) === relationshipName);
  const target = relationship
    ? deployment.datasets.find((item) => String(item.name) === String(relationship.target))
    : undefined;
  const dimension = target?.dimensions.find((item) => String(item.name) === name);
  return dimension ? { dimension, name: field, relationship: relationshipName } : null;
}

/** The filters each dataset offers, from the live contract. */
export function dashboardFilterCatalog(
  deployment: ProtocolDeploymentContractAnyVersion,
  datasets: ReadonlySet<string>,
  allowedDatasets: ReadonlySet<string> = datasets,
): DashboardDatasetFilters[] {
  return deployment.datasets
    .filter((dataset) => datasets.has(String(dataset.name)))
    .map((dataset) => {
      const offered = datasetFilterCapabilities(deployment, dataset, allowedDatasets);
      const filters = offered.map((filter) => {
        const resolved = dimensionOf(deployment, dataset, filter.field);
        const type = resolved?.dimension.type ?? "string";
        const bare = resolved?.dimension.label ?? filter.name;
        // A joined field's own label, from its dataset, reads with its relationship,
        // unless it already says it ("Project", not "Project (project)").
        const own = resolved?.dimension.label ?? String(resolved?.dimension.name);
        const joined =
          resolved &&
          "relationship" in resolved &&
          (filter.label ?? bare) === bare &&
          !own.toLowerCase().includes(String(resolved.relationship).toLowerCase())
            ? `${own} (${resolved.relationship})`
            : undefined;
        return {
          name: filter.name,
          label: joined ?? filter.label ?? bare,
          operators: filter.operators.filter((operator): operator is SharedFilterOperator =>
            SHARED_OPERATORS.includes(operator as SharedFilterOperator),
          ),
          type,
          field: resolved && resolved.dimension.groupable !== false ? resolved.name : null,
          ...(filter.operators.includes("like") ? { searchable: true } : {}),
        };
      });
      const bounds = (filter: DashboardFilterOption) =>
        filter.type === "timestamp" &&
        filter.operators.includes("gte") &&
        filter.operators.includes("lt");
      // Only the dataset's own time field takes the date range. A dataset
      // without one (org units, topics) has no date: any other timestamp is a
      // property of the row (`valid_to`, `createdAt`), and bounding by it
      // would quietly answer a different question.
      const fieldOf = new Map(
        offered.map((filter: ContractFilterCapability) => [filter.name, filter.field]),
      );
      const local = new Set(effectiveFilters(dataset).map((filter) => filter.name));
      const date = dataset.timeField
        ? filters.find(
            (filter) =>
              bounds(filter) &&
              local.has(filter.name) &&
              fieldOf.get(filter.name) === String(dataset.timeField),
          )
        : undefined;
      // Each local time field's bounding filter, the time field's first.
      const timeFilters: Record<string, string> = {};
      for (const filter of [...(date ? [date] : []), ...filters])
        if (bounds(filter) && local.has(filter.name)) {
          const field = String(fieldOf.get(filter.name));
          timeFilters[field] ??= filter.name;
        }
      const count = dataset.measures.find(
        (measure) =>
          "aggregation" in measure && measure.aggregation === "count" && !measure.filters.length,
      );
      return {
        dataset: String(dataset.name),
        dateFilter: date ? date.name : null,
        ...(Object.keys(timeFilters).length ? { timeFilters } : {}),
        filters,
        countMeasure: count ? String(count.name) : null,
      };
    });
}

import type { AgentSafeCatalog } from "@hypequery/datasets";
import type { ProtocolDeploymentContractAnyVersion } from "@hypequery/protocol";
import { dashboardFieldCatalog, type DashboardDatasetFields } from "@/lib/dashboards/field-catalog";
import {
  dashboardFilterCatalog,
  type DashboardDatasetFilters,
  type DashboardFilterOption,
} from "@/lib/dashboards/filter-catalog";
import { datasetAllowedFilters } from "@/lib/contracts";

export type EndUserDashboardCatalog = {
  readonly fields: DashboardDatasetFields[];
  readonly filters: DashboardDatasetFilters[];
};

type Visible = {
  readonly dimensions: ReadonlySet<string>;
  readonly measures: ReadonlySet<string>;
  /** Declared filters, by name. */
  readonly filters: ReadonlySet<string>;
  /** Local dimensions a query may filter by their own name. */
  readonly filterable: ReadonlySet<string>;
  readonly timeField: boolean;
  /** Named segments the catalog lists; their conditions are never shown. */
  readonly segments: ReadonlySet<string>;
};

/** What the end user's projected catalog shows of each dataset, as name sets. */
function visibleOf(catalog: AgentSafeCatalog) {
  const measuresOf = new Map(
    catalog.datasets.map((dataset) => [
      dataset.name,
      new Set(dataset.measures.map((measure) => measure.name)),
    ]),
  );
  return new Map<string, Visible>(
    catalog.datasets.map((dataset) => [
      dataset.name,
      {
        dimensions: new Set([
          ...dataset.dimensions.map((dimension) => dimension.name),
          ...(dataset.relationships ?? []).flatMap((relationship) =>
            relationship.fields.map((field) => `${relationship.name}.${field}`),
          ),
        ]),
        measures: new Set([
          ...dataset.measures.map((measure) => measure.name),
          // A measure through a relationship the catalog shows, which its target shows too.
          ...(dataset.relationships ?? []).flatMap((relationship) =>
            [...(measuresOf.get(relationship.target) ?? [])].map(
              (measure) => `${relationship.name}.${measure}`,
            ),
          ),
        ]),
        filters: new Set(dataset.filters.map((filter) => filter.name)),
        filterable: new Set(
          dataset.dimensions
            .filter((dimension) => dimension.filterable)
            .map((dimension) => dimension.name),
        ),
        timeField: dataset.timeDimension !== null,
        segments: new Set((dataset.segments ?? []).map((segment) => segment.name)),
      },
    ]),
  );
}

/**
 * The dashboard's field and filter catalogs for one embedded end
 * user: the same rules as `dashboardFieldCatalog` and
 * `dashboardFilterCatalog`, over only the datasets in their permission-set
 * projected catalog (`embedChatCatalog`), and within each only the fields
 * that catalog shows. A joined `rel.field` is offered only when the catalog
 * shows it, which needs the target dataset in the permission set and the
 * field visible there. A joined `rel.measure` likewise needs the
 * catalog to show that relationship and its target to show the measure; the
 * catalog lists a relationship only with a field of it shown, so one whose
 * target shows measures but no dimension offers none. A hidden dataset or
 * field is absent, never marked.
 *
 * Tenant-scoped datasets are queryable for end users (the gateway applies
 * their tenant), so no member `data:all-customers` rule narrows these.
 */
export function endUserDashboardCatalog(
  deployment: ProtocolDeploymentContractAnyVersion,
  catalog: AgentSafeCatalog,
  options: { readonly joinedMeasures?: boolean } = {},
): EndUserDashboardCatalog {
  const visible = visibleOf(catalog);
  const datasets = new Set(visible.keys());
  const declared = new Map(
    deployment.datasets.map((dataset) => [
      String(dataset.name),
      new Set(datasetAllowedFilters(dataset).map((filter) => String(filter.name))),
    ]),
  );
  // A declared filter needs its field visible (the catalog lists it); an
  // implied local one, its dimension visible and filterable; a joined
  // `rel.field` one, that relationship field shown (the capability list
  // already offers only the target's filterable dimensions).
  const filterShown = (dataset: string, name: string) => {
    const shown = visible.get(dataset);
    if (!shown) return false;
    if (declared.get(dataset)?.has(name)) return shown.filters.has(name);
    if (shown.filterable.has(name)) return true;
    return name.includes(".") && shown.dimensions.has(name);
  };

  // `true`: every published dataset is reachable by the member rule, so only the catalog narrows.
  const fields = dashboardFieldCatalog(deployment, datasets, true, options).flatMap((entry) => {
    const shown = visible.get(entry.dataset);
    if (!shown) return [];
    const { segments: allSegments, timeKeys: allTimeKeys, ...rest } = entry;
    const segments = (allSegments ?? []).filter((segment) => shown.segments.has(segment.name));
    // The time field while the catalog shows it, and an alternate whose dimension it shows.
    const timeKeys = shown.timeField
      ? (allTimeKeys ?? []).filter((key, index) => index === 0 || shown.dimensions.has(key.name))
      : [];
    return [
      {
        ...rest,
        measures: entry.measures.filter((measure) => shown.measures.has(measure.name)),
        dimensions: entry.dimensions.filter((dimension) => shown.dimensions.has(dimension.name)),
        filters: entry.filters.filter((name) => filterShown(entry.dataset, name)),
        timeField: entry.timeField && shown.timeField,
        ...(segments.length ? { segments } : {}),
        ...(timeKeys.length > 1 ? { timeKeys } : {}),
      },
    ];
  });

  const filters = dashboardFilterCatalog(deployment, datasets).flatMap((entry) => {
    const shown = visible.get(entry.dataset);
    if (!shown) return [];
    const options = entry.filters
      .filter((option) => filterShown(entry.dataset, option.name))
      .map((option): DashboardFilterOption =>
        option.field === null || shown.dimensions.has(option.field)
          ? option
          : { ...option, field: null },
      );
    const names = new Set(options.map((option) => option.name));
    // Only the dataset's own time field bounds its date range (see `dashboardFilterCatalog`).
    const dateFilter = entry.dateFilter && names.has(entry.dateFilter) ? entry.dateFilter : null;
    return [
      {
        ...entry,
        dateFilter,
        filters: options,
        countMeasure:
          entry.countMeasure && shown.measures.has(entry.countMeasure) ? entry.countMeasure : null,
      },
    ];
  });

  return { fields, filters };
}

import type { ProtocolDeploymentContractAnyVersion } from "@hypequery/protocol";
import type {
  CatalogDimension,
  CatalogField,
  CatalogMeasure,
  DashboardDatasetFields,
} from "@hypequery/embed/internal/dashboard-lib/field-catalog";
import { datasetShape } from "@/lib/analyses/run-query";
import { memberQueryableDatasets } from "@/lib/analyses/member-query";
import { datasetFilterCapabilities } from "@/lib/analyses/filter-capabilities";
import {
  datasetSegments,
  datasetTimeKeys,
  joinableMeasures,
  JOINED_MEASURES_ON_PUBLISHED,
} from "@/lib/contracts";
import { eventModelOf } from "@/lib/analyses/run-event-analysis";

export type {
  CatalogDimension,
  CatalogField,
  CatalogMeasure,
  DashboardDatasetFields,
} from "@hypequery/embed/internal/dashboard-lib/field-catalog";

const described = (description: string | undefined) =>
  description?.trim() ? { description: description.trim() } : {};

type Dataset = ProtocolDeploymentContractAnyVersion["datasets"][number];

type Measure = Dataset["measures"][number];

/** A window or shift measure's `measure`, the base measure it wraps. */
const wrapped = (measure: Measure | undefined) =>
  measure && "measure" in measure && typeof measure.measure === "string"
    ? String(measure.measure)
    : undefined;

/** A window or shift measure, or a derived one computed from one (Core's `dependsOnTime`). */
function dependsOnTime(
  measure: Measure | undefined,
  byName: ReadonlyMap<string, Measure>,
  seen: ReadonlySet<string> = new Set(),
): boolean {
  if (!measure || seen.has(String(measure.name))) return false;
  const kind = "kind" in measure ? measure.kind : undefined;
  if (kind === "window" || kind === "shift") return true;
  const next = new Set([...seen, String(measure.name)]);
  const uses = "uses" in measure && Array.isArray(measure.uses) ? measure.uses : [];
  return uses.some((use: { readonly measure: unknown }) =>
    dependsOnTime(byName.get(String(use.measure)), byName, next),
  );
}

/**
 * What the editor needs of a measure to offer only the calculations and
 * filters Core takes for it: a base measure's aggregation, or a derived or
 * time measure's kind, with the aggregation a time measure's base has and
 * whether a derived one reads a time measure.
 */
function measureShape(
  measure: Measure,
  byName: ReadonlyMap<string, Measure>,
): Pick<CatalogMeasure, "aggregation" | "kind" | "overTime"> {
  if ("kind" in measure && measure.kind !== undefined) {
    const kind = String(measure.kind);
    if (kind === "window" || kind === "shift") {
      const base = byName.get(wrapped(measure) ?? "");
      return base && "aggregation" in base && base.aggregation !== undefined
        ? { kind, aggregation: String(base.aggregation) }
        : { kind };
    }
    return dependsOnTime(measure, byName) ? { kind, overTime: true } : { kind };
  }
  if ("aggregation" in measure && measure.aggregation !== undefined)
    return { aggregation: String(measure.aggregation) };
  return {};
}

/** The dataset's named segments (contract 3), by label; nothing when it declares none. */
function segmentsOf(dataset: Dataset): { segments?: CatalogField[] } {
  const segments = datasetSegments(dataset).map((segment): CatalogField => ({
    name: String(segment.name),
    label: segment.label ?? String(segment.name),
    ...described(segment.description),
  }));
  return segments.length ? { segments } : {};
}

/**
 * The time axes a tile may group by, the time field first and labelled as
 * its dimension is: only when the dataset has alternates to choose among.
 */
function timeKeysOf(dataset: Dataset): { timeKeys?: CatalogField[] } {
  const keys = datasetTimeKeys(dataset);
  if (keys.length < 2) return {};
  return {
    timeKeys: keys.map((key) => {
      const dimension = dataset.dimensions.find((item) => String(item.name) === String(key));
      return { name: String(key), label: dimension?.label ?? String(key) };
    }),
  };
}

/**
 * The tile editor's fields: per member-queryable dataset, its measures
 * and its groupable dimensions, local and one hop through a relationship into
 * another dataset the member may query, the way `knownFields` in
 * `lib/analyses/drift.ts` accepts them. Nothing else can be picked, so the
 * editor can't build a tile Published can't run.
 *
 * Measures through a relationship (`customer.lifetimeValue`) join them
 * once Published runs them (`JOINED_MEASURES_ON_PUBLISHED`): only the target
 * measures Core takes through that relationship's kind
 * (`relationshipMeasureRefusal`), into a dataset the member may query.
 */
export function dashboardFieldCatalog(
  deployment: ProtocolDeploymentContractAnyVersion,
  datasets: ReadonlySet<string>,
  /** The member holds `data:all-customers` (decision 0022). */
  allCustomers: boolean,
  options: {
    /** List measures through a relationship; Published's data plane decides by default. */
    readonly joinedMeasures?: boolean;
  } = {},
): DashboardDatasetFields[] {
  const withJoinedMeasures = options.joinedMeasures ?? JOINED_MEASURES_ON_PUBLISHED;
  const byName = new Map(deployment.datasets.map((dataset) => [String(dataset.name), dataset]));
  // Never wider than this member may query.
  const queryable = new Set(memberQueryableDatasets(deployment, allCustomers));
  const visible = new Set([...datasets].filter((name) => queryable.has(name)));
  const allowed = (name: string) => visible.has(name);
  return deployment.datasets
    .filter((dataset) => allowed(String(dataset.name)))
    .map((dataset) => {
      const name = String(dataset.name);
      // An event dataset takes funnel and retention tiles, as chat offers them.
      const events = eventModelOf(dataset);
      const formats = datasetShape(deployment, name)?.formats ?? {};
      const measuresByName = new Map<string, Measure>(
        dataset.measures.map((measure) => [String(measure.name), measure]),
      );
      const local = dataset.dimensions
        .filter((dimension) => dimension.groupable !== false)
        .map((dimension): CatalogDimension => ({
          name: String(dimension.name),
          label: dimension.label ?? String(dimension.name),
          ...described(dimension.description),
          type: String(dimension.type),
          joined: false,
        }));
      const joined = dataset.relationships.flatMap((relationship) => {
        const target = byName.get(String(relationship.target));
        if (!target || !allowed(String(target.name)) || relationship.queryable === false) return [];
        return target.dimensions
          .filter((dimension) => dimension.groupable !== false)
          .map((dimension): CatalogDimension => ({
            name: `${String(relationship.name)}.${String(dimension.name)}`,
            label: `${dimension.label ?? String(dimension.name)} (${String(relationship.name)})`,
            ...described(dimension.description),
            type: String(dimension.type),
            joined: true,
          }));
      });
      const joinedMeasures = withJoinedMeasures
        ? dataset.relationships.flatMap((relationship) => {
            const target = byName.get(String(relationship.target));
            if (!target || !allowed(String(target.name))) return [];
            const targetFormats = datasetShape(deployment, String(target.name))?.formats ?? {};
            return joinableMeasures(relationship, target).map((measure): CatalogMeasure => {
              const format = targetFormats[String(measure.name)];
              return {
                name: `${String(relationship.name)}.${String(measure.name)}`,
                label: `${measure.label ?? String(measure.name)} (${String(relationship.name)})`,
                ...described(measure.description),
                ...(format ? { format } : {}),
                joined: true,
              };
            });
          })
        : [];
      return {
        dataset: name,
        label: name,
        ...described(dataset.description),
        measures: [
          ...dataset.measures.map((measure): CatalogMeasure => {
            const format = formats[String(measure.name)];
            return {
              name: String(measure.name),
              label: measure.label ?? String(measure.name),
              ...described(measure.description),
              ...(format ? { format } : {}),
              ...measureShape(measure, measuresByName),
            };
          }),
          ...joinedMeasures,
        ],
        dimensions: [...local, ...joined],
        filters: datasetFilterCapabilities(deployment, dataset, visible).map(
          (filter) => filter.name,
        ),
        timeField: dataset.timeField !== undefined,
        ...segmentsOf(dataset),
        ...timeKeysOf(dataset),
        ...(events ? { events } : {}),
      };
    });
}

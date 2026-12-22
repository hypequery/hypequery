import type {
  ProtocolDeploymentContractAnyVersion,
  ProtocolDeploymentDatasetAnyVersion,
} from "@hypequery/protocol";
import type { BrokenTile } from "@hypequery/embed/internal/dashboard-lib/record";
import {
  calculationColumnNames,
  type QueryCalculation,
  type QueryFormulaArgument,
} from "@hypequery/embed/internal/dashboard-lib/calculations";
import { sharedFilterNames } from "@hypequery/embed/internal/dashboard-lib/tile-query";
import { transformResultFields } from "@hypequery/embed/internal/dashboard-lib/transforms";
import {
  datasetSegments,
  datasetTimeKeys,
  JOINED_MEASURES_ON_PUBLISHED,
  relationshipMeasureNames,
} from "@/lib/contracts";
import {
  filterNamesOf,
  type AnalysisDocument,
  type AnalysisTile,
  type QueryFilter,
} from "./document";
import { datasetFilterCapabilities } from "./filter-capabilities";

export type { BrokenTile };

type Known = {
  readonly dimensions: ReadonlySet<string>;
  readonly measures: ReadonlySet<string>;
  /** The dataset's own measures: the only ones Core's calculations read. */
  readonly ownMeasures: ReadonlySet<string>;
  readonly filters: ReadonlySet<string>;
  readonly segments: ReadonlySet<string>;
  /** The time field and its alternates: what a tile's `timeKey` may name. */
  readonly timeKeys: ReadonlySet<string>;
  readonly timeField: boolean;
};

/**
 * What a tile on this dataset may reference, as the data plane accepts it:
 * local and one-hop dimensions, local measures (and, once Published runs
 * them, the one-hop measures Core takes: `JOINED_MEASURES_ON_PUBLISHED`),
 * declared filters and one-hop dimensions as filter fields. Joins into
 * datasets the viewer can't see contribute nothing, so a hidden target reads
 * exactly like a missing one.
 */
function knownFields(
  dataset: ProtocolDeploymentDatasetAnyVersion,
  deployment: ProtocolDeploymentContractAnyVersion,
  allowedDatasets?: ReadonlySet<string>,
  joinedMeasures = JOINED_MEASURES_ON_PUBLISHED,
): Known {
  const datasets = new Map(
    deployment.datasets.map((candidate) => [String(candidate.name), candidate]),
  );
  const dimensions = new Set(
    dataset.dimensions
      .filter((dimension) => dimension.groupable !== false)
      .map((dimension) => String(dimension.name)),
  );
  for (const relationship of dataset.relationships) {
    const target = datasets.get(String(relationship.target));
    if (
      relationship.queryable === false ||
      !target ||
      (allowedDatasets && !allowedDatasets.has(String(target.name)))
    )
      continue;
    for (const dimension of target.dimensions.filter((item) => item.groupable !== false)) {
      dimensions.add(`${String(relationship.name)}.${String(dimension.name)}`);
    }
  }
  return {
    dimensions,
    ownMeasures: new Set(dataset.measures.map((measure) => String(measure.name))),
    measures: new Set([
      ...dataset.measures.map((measure) => String(measure.name)),
      ...(joinedMeasures
        ? relationshipMeasureNames(
            dataset,
            datasets,
            (target) => !allowedDatasets || allowedDatasets.has(target),
          )
        : []),
    ]),
    filters: new Set(
      datasetFilterCapabilities(deployment, dataset, allowedDatasets).map((filter) => filter.name),
    ),
    segments: new Set(datasetSegments(dataset).map((segment) => String(segment.name))),
    timeKeys: new Set(datasetTimeKeys(dataset).map(String)),
    timeField: dataset.timeField !== undefined,
  };
}

/** The measures, or earlier calculations, one calculation reads. */
function calculationInputs(entry: QueryCalculation): string[] {
  if ("compare" in entry) return [...entry.compare.measures];
  if ("formula" in entry) {
    const names: string[] = [];
    const walk = (argument: QueryFormulaArgument) => {
      if (typeof argument === "string") names.push(argument);
      else if (typeof argument === "object") argument.args.forEach(walk);
    };
    walk(entry.formula);
    return names;
  }
  if ("filter" in entry) return [entry.filter.measure];
  if ("shift" in entry) return [entry.shift.measure];
  if ("window" in entry) return [entry.window.measure];
  if ("rank" in entry) return [entry.rank.measure];
  if ("share" in entry) return [entry.share.measure];
  if ("total" in entry) return [entry.total.measure];
  return [entry.nested.measure];
}

function missingFields(tile: AnalysisTile, known: Known): string[] {
  const missing = new Set<string>();
  const need = (name: string | undefined, ...sets: ReadonlySet<string>[]) => {
    if (name !== undefined && name !== "period" && !sets.some((set) => set.has(name)))
      missing.add(name);
  };
  const { query } = tile;
  // Columns the query itself adds: calculations' outputs, and transforms' after them.
  const calculated = new Set(calculationColumnNames(query.calculations));
  const produced = new Set(transformResultFields(query));
  for (const name of query.dimensions ?? []) need(name, known.dimensions);
  for (const name of query.measures ?? []) need(name, known.measures);
  for (const entry of query.orderBy ?? [])
    need(entry.field, known.dimensions, known.measures, calculated);
  // Every filter a tile's filters read, inside and/or/not groups too.
  for (const name of filterNamesOf(query.filters)) need(name, known.filters);
  for (const name of query.segments ?? []) need(name, known.segments);
  if (query.timeKey) need(query.timeKey, known.timeKeys);
  for (const entry of query.calculations ?? []) {
    for (const name of calculationInputs(entry)) need(name, known.ownMeasures, calculated);
    // A per-group value regroups by dimensions the query needn't select (RFC 0032).
    if ("nested" in entry) for (const name of entry.nested.grain) need(name, known.dimensions);
    if ("filter" in entry)
      for (const name of filterNamesOf(entry.filter.where as QueryFilter[]))
        need(name, known.filters);
  }
  for (const name of query.limitBy?.by ?? []) need(name, known.dimensions);
  if (query.other) {
    need(query.other.dimension, known.dimensions);
    need(query.other.measure, known.ownMeasures);
  }
  need(tile.chart.x, known.dimensions);
  need(tile.chart.series, known.dimensions);
  for (const name of tile.chart.y ?? []) need(name, known.measures, produced);
  // Grouping by period, or charting it, needs the dataset's time field.
  if ((tile.query.by !== undefined || tile.chart.x === "period") && !known.timeField)
    missing.add("period");
  return [...missing].sort();
}

/**
 * The tiles an analysis can no longer run against a published contract
 * (decision 0015 §7). Analyses are always live, so a publish that removes a
 * field a tile uses breaks that tile; it is shown as broken, naming the
 * field, rather than silently changing. `allowedDatasets` narrows to what the
 * viewer's permission set exposes.
 */
export function brokenTiles(
  document: AnalysisDocument,
  deployment: ProtocolDeploymentContractAnyVersion,
  allowedDatasets?: ReadonlySet<string>,
  options: {
    /** Whether a measure through a relationship runs; Published's data plane decides by default. */
    readonly joinedMeasures?: boolean;
  } = {},
): readonly BrokenTile[] {
  const datasets = new Map(deployment.datasets.map((dataset) => [String(dataset.name), dataset]));
  const broken: BrokenTile[] = [];
  for (const tile of document.tiles) {
    const dataset = datasets.get(tile.dataset);
    if (!dataset || !dataset.endpoint || (allowedDatasets && !allowedDatasets.has(tile.dataset))) {
      broken.push({ tileId: tile.id, reason: "dataset-unavailable", missing: [] });
      continue;
    }
    const missing = missingFields(
      tile,
      knownFields(dataset, deployment, allowedDatasets, options.joinedMeasures),
    );
    if (missing.length > 0) broken.push({ tileId: tile.id, reason: "fields-missing", missing });
  }
  return broken;
}

/**
 * Shared filters no tile's dataset declares any more. They would otherwise be
 * skipped silently, showing unfiltered numbers under a filter the user set.
 */
export function brokenSharedFilters(
  document: AnalysisDocument,
  deployment: ProtocolDeploymentContractAnyVersion,
  allowedDatasets?: ReadonlySet<string>,
): readonly string[] {
  const used = new Set(document.tiles.map((tile) => tile.dataset));
  const declared = new Set(
    deployment.datasets
      .filter((dataset) => used.has(String(dataset.name)))
      .flatMap((dataset) =>
        datasetFilterCapabilities(deployment, dataset, allowedDatasets).map(
          (filter) => filter.name,
        ),
      ),
  );
  return sharedFilterNames(document.filters).filter((name) => !declared.has(name));
}

export type DocumentDrift = {
  readonly brokenTiles: readonly BrokenTile[];
  readonly brokenFilters: readonly string[];
};

/**
 * What a viewer would see fail on the published contract: broken tiles, and
 * shared filters no tile's dataset declares. With no published release every
 * tile is unavailable until there is one. `queryable` is the datasets this
 * viewer may run (a permission set, or a member's queryable datasets).
 */
export function documentDrift(
  document: AnalysisDocument,
  deployment: ProtocolDeploymentContractAnyVersion | undefined,
  queryable?: ReadonlySet<string>,
): DocumentDrift {
  if (!deployment)
    return {
      brokenTiles: document.tiles.map((tile) => ({
        tileId: tile.id,
        reason: "dataset-unavailable",
        missing: [],
      })),
      brokenFilters: sharedFilterNames(document.filters),
    };
  return {
    brokenTiles: brokenTiles(document, deployment, queryable),
    brokenFilters: brokenSharedFilters(document, deployment, queryable),
  };
}

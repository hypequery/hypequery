import type { ProtocolDeploymentContractAnyVersion } from "@hypequery/protocol";
import type { AnalysisDocument, AnalysisTile } from "@/lib/analyses/document";
import type {
  AnalysisCoverageTile,
  AnalysisDateCoverage,
  AnalysisFilterCoverage,
} from "@/lib/analyses/tools";
import { dashboardFilterCatalog } from "./filter-catalog";
import {
  ignoresDateRange,
  isSharedGroup,
  ownsDateFilter,
  sharedFilterKey,
  tileQuery,
  type SharedFilter,
} from "./tile-query";

/** What a new dashboard opens with when the assistant set no range of its own. */
export const DEFAULT_DATE_RANGE = { preset: "last-12-months" } as const;

export type DashboardDefaultsResult = {
  readonly document: AnalysisDocument;
  readonly filterCoverage: readonly AnalysisFilterCoverage[];
  /** Only when the dashboard has a date range. */
  readonly dateCoverage?: AnalysisDateCoverage;
  readonly warnings: readonly string[];
};

/** A tile that reads as a trend over time: grouped by a time grain, or drawn as a line or area. */
function trend(tile: AnalysisTile) {
  return tile.query.by !== undefined || tile.chart.type === "line" || tile.chart.type === "area";
}

/**
 * The document with only the pinned filters some tile's dataset declares,
 * which tiles each one reaches, and a warning for every pin it dropped: what
 * the assistant reads back after any change to a dashboard's pins or tiles.
 */
export function pinnedFilterCoverage(
  document: AnalysisDocument,
  deployment: ProtocolDeploymentContractAnyVersion,
  /** The datasets the member may query: a filter only theirs reach counts. */
  allowedDatasets: ReadonlySet<string>,
): DashboardDefaultsResult {
  const catalog = dashboardFilterCatalog(
    deployment,
    new Set(document.tiles.map((tile) => tile.dataset)),
    allowedDatasets,
  );
  const declared = new Set(catalog.flatMap((entry) => entry.filters.map((filter) => filter.name)));
  const pinned = (document.pinnedFilters ?? []).filter((name) => declared.has(name));
  const dropped = (document.pinnedFilters ?? []).filter((name) => !declared.has(name));
  const next: AnalysisDocument = { ...document };
  delete next.pinnedFilters;
  if (pinned.length) next.pinnedFilters = pinned;
  const byDataset = new Map(catalog.map((entry) => [entry.dataset, entry]));
  // Each pinned or set filter's reach, as the tiles would run it once set (`tileQuery`): a
  // tile whose own filters read the same field, in an and/or/not group too, keeps its own.
  // An "any of" group reaches a tile whole or not at all, under its key ("plan or country").
  const names = [
    ...new Set([
      ...pinned,
      ...next.filters.flatMap((item) => (isSharedGroup(item) ? [] : [item.filter])),
    ]),
  ];
  const entries: { key: string; probe: SharedFilter }[] = [
    ...names.map((filter) => ({ key: filter, probe: { filter, operator: "isNotNull" as const } })),
    ...next.filters.filter(isSharedGroup).map((group) => ({
      key: sharedFilterKey(group),
      probe: {
        any: group.any.map((item) => ({ filter: item.filter, operator: "isNotNull" as const })),
      },
    })),
  ];
  const filterCoverage = entries.map(({ key: filter, probe }) => {
    const appliesTo: AnalysisCoverageTile[] = [];
    const skipped: AnalysisCoverageTile[] = [];
    const ignored: AnalysisCoverageTile[] = [];
    const overridden: AnalysisCoverageTile[] = [];
    const view = { filters: [probe] };
    for (const tile of next.tiles) {
      const named = { id: tile.id, title: tile.title };
      const plan = tileQuery(tile, view, byDataset.get(tile.dataset), new Date(0));
      if (plan.ignored.length) ignored.push(named);
      else if (plan.overridden.length) overridden.push(named);
      // Reach is by name: a viewer's operator the dataset can't take is a note at view time.
      else if (plan.applied.length || plan.refused.length) appliesTo.push(named);
      else skipped.push(named);
    }
    return { filter, appliesTo, skipped, ignored, ...(overridden.length ? { overridden } : {}) };
  });
  // The date range's reach: only tiles whose dataset has a time field, and that don't ignore it.
  let dateCoverage: AnalysisDateCoverage | undefined;
  if (next.dateRange) {
    const appliesTo: AnalysisCoverageTile[] = [];
    const noTimeField: AnalysisCoverageTile[] = [];
    const ignored: AnalysisCoverageTile[] = [];
    const overridden: AnalysisCoverageTile[] = [];
    for (const tile of next.tiles) {
      const named = { id: tile.id, title: tile.title };
      const catalog = byDataset.get(tile.dataset);
      if (ignoresDateRange(tile)) ignored.push(named);
      else if (!catalog?.dateFilter) noTimeField.push(named);
      // The tile bounds the same date with its own filter, which wins.
      else if (ownsDateFilter(tile, catalog)) overridden.push(named);
      else appliesTo.push(named);
    }
    dateCoverage = {
      appliesTo,
      noTimeField,
      ignored,
      ...(overridden.length ? { overridden } : {}),
    };
  }
  return {
    document: next,
    filterCoverage,
    ...(dateCoverage ? { dateCoverage } : {}),
    warnings: dropped.map(
      (filter) =>
        `Filter "${filter}" was not saved because none of the dashboard's datasets supports it.`,
    ),
  };
}

/**
 * A new dashboard as it should open: with a date range when its tiles
 * show trends and their datasets have a time the range can bound, and with
 * only pinned filters some tile's dataset declares, so every chip on the bar
 * works. A range or filters the assistant chose are kept when they apply.
 * With it, the filter feedback an assistant needs to describe it honestly.
 */
export function dashboardDefaultsResult(
  document: AnalysisDocument,
  deployment: ProtocolDeploymentContractAnyVersion,
  /** The datasets the member may query. */
  allowedDatasets: ReadonlySet<string>,
): DashboardDefaultsResult {
  const result = pinnedFilterCoverage(document, deployment, allowedDatasets);
  if (result.document.dateRange) return result;
  const catalog = dashboardFilterCatalog(
    deployment,
    new Set(document.tiles.map((tile) => tile.dataset)),
    allowedDatasets,
  );
  const timed = new Set(catalog.filter((entry) => entry.dateFilter).map((entry) => entry.dataset));
  if (!document.tiles.some((tile) => trend(tile) && timed.has(tile.dataset))) return result;
  return { ...result, document: { ...result.document, dateRange: DEFAULT_DATE_RANGE } };
}

import type { ProtocolDeploymentContractAnyVersion } from "@hypequery/protocol";
import type { AnalysisDocument, AnalysisTile } from "@/lib/analyses/document";
import { brokenTiles, documentDrift, type DocumentDrift } from "@/lib/analyses/drift";
import { datasetFilterCapabilities } from "@/lib/analyses/filter-capabilities";
import { memberQueryableDatasets } from "@/lib/analyses/member-query";
import type { ActiveDeploymentContract } from "@/lib/control-plane/active-contract";
import type { MemberContract } from "@/lib/control-plane/member-contract";
import {
  conditionsOf,
  sharedFilterNames,
} from "@hypequery/embed/internal/dashboard-lib/tile-query";
import { CHART_KINDS } from "@hypequery/embed/internal/charts";

/** Said wherever a shared dashboard's tile is over data the viewer has no access to. */
export const NO_ACCESS_TILE = "You don't have access to this data.";

/** What stands in for such a tile: its place on the dashboard, and nothing it was about. */
const placeholder = (
  tile: Pick<AnalysisTile, "id" | "layout">,
  width: NonNullable<AnalysisTile["layout"]>["w"],
): AnalysisTile => ({
  id: tile.id,
  title: "Limited data",
  dataset: "",
  query: {},
  chart: { type: "table" },
  // A tile with no width of its own takes its chart's, which the table here would widen.
  layout: { ...tile.layout, w: tile.layout?.w ?? width },
});

/** The release whole, and as the viewer may see it (`memberContract`). */
export type ViewerRelease = {
  readonly whole: ActiveDeploymentContract | undefined;
  readonly open: MemberContract | undefined;
  readonly allCustomers: boolean;
};

/**
 * The tiles of someone else's dashboard that dataset limits close to the
 * viewer: ones they can't run, unless they would be broken in just the same
 * way with every dataset open. A dataset nobody publishes any more counts as
 * closed, so the two can't be told apart.
 */
function closedTiles(
  document: AnalysisDocument,
  { whole, open, allCustomers }: ViewerRelease,
): ReadonlySet<string> {
  if (!open?.limitedForMember || !whole) return new Set();
  const queryable = (deployment: ProtocolDeploymentContractAnyVersion) =>
    new Set(memberQueryableDatasets(deployment, allCustomers));
  const openNames = new Set(open.deployment.datasets.map((dataset) => String(dataset.name)));
  const anyway = new Map(
    brokenTiles(document, whole.deployment, queryable(whole.deployment)).map((tile) => [
      tile.tileId,
      tile.missing.join(),
    ]),
  );
  const datasetOf = new Map(document.tiles.map((tile) => [tile.id, tile.dataset]));
  return new Set([
    ...brokenTiles(document, open.deployment, queryable(open.deployment))
      .filter(
        (tile) =>
          !openNames.has(datasetOf.get(tile.tileId)!) ||
          anyway.get(tile.tileId) !== tile.missing.join(),
      )
      .map((tile) => tile.tileId),
    ...(document.eventTiles ?? [])
      .filter((tile) => !openNames.has(tile.dataset))
      .map((tile) => tile.id),
  ]);
}

/** Whether one tile of someone else's dashboard is closed to the viewer. */
export const isClosedTile = (
  dashboard: { readonly document: AnalysisDocument; readonly mine: boolean },
  tileId: string | undefined,
  release: ViewerRelease,
) =>
  tileId !== undefined && !dashboard.mine && closedTiles(dashboard.document, release).has(tileId);

/** The filters, and pins, some open tile's dataset declares: the rest may be about closed data. */
function withOpenFilters(
  document: AnalysisDocument,
  open: ProtocolDeploymentContractAnyVersion,
): AnalysisDocument {
  const used = new Set(document.tiles.map((tile) => tile.dataset));
  const declared = new Set(
    open.datasets
      .filter((dataset) => used.has(String(dataset.name)))
      .flatMap((dataset) => datasetFilterCapabilities(open, dataset).map((filter) => filter.name)),
  );
  const { pinnedFilters, display, ...rest } = document;
  // Colours are kept by category, which is data too.
  const plainDisplay = { ...display, colors: undefined };
  return {
    ...rest,
    filters: document.filters.filter((filter) =>
      conditionsOf(filter).every((condition) => declared.has(condition.filter)),
    ),
    ...(pinnedFilters ? { pinnedFilters: pinnedFilters.filter((name) => declared.has(name)) } : {}),
    ...(display ? { display: plainDisplay } : {}),
  };
}

/**
 * The document without its closed tiles: what a copy of someone else's
 * dashboard holds.
 */
export function openTilesOnly(document: AnalysisDocument, release: ViewerRelease) {
  const closed = closedTiles(document, release);
  if (closed.size === 0 || !release.open) return document;
  const { eventTiles, ...rest } = document;
  const events = (eventTiles ?? []).filter((tile) => !closed.has(tile.id));
  return withOpenFilters(
    {
      ...rest,
      tiles: document.tiles.filter((tile) => !closed.has(tile.id)),
      ...(events.length ? { eventTiles: events } : {}),
    },
    release.open.deployment,
  );
}

/**
 * A dashboard as one viewer sees it: its document, and what of it can't run
 * for them. Someone else's tiles over closed data keep their place and lose
 * everything else, so the page can say why without naming the data. In their
 * own dashboard a closed dataset reads as one that isn't published.
 */
export function dashboardAsViewed(
  dashboard: { readonly document: AnalysisDocument; readonly mine: boolean },
  release: ViewerRelease,
): { readonly document: AnalysisDocument } & DocumentDrift {
  const { open, allCustomers } = release;
  const queryable = open && new Set(memberQueryableDatasets(open.deployment, allCustomers));
  const closed: ReadonlySet<string> = dashboard.mine
    ? new Set()
    : closedTiles(dashboard.document, release);
  if (closed.size === 0 || !open)
    return {
      document: dashboard.document,
      ...documentDrift(dashboard.document, open?.deployment, queryable),
    };
  const remaining = openTilesOnly(dashboard.document, release);
  const drift = documentDrift(remaining, open.deployment, queryable);
  const names = new Set(sharedFilterNames(remaining.filters));
  return {
    document: {
      ...remaining,
      tiles: [
        ...dashboard.document.tiles.map((tile) =>
          closed.has(tile.id) ? placeholder(tile, CHART_KINDS[tile.chart.type].tile.width) : tile,
        ),
        ...(dashboard.document.eventTiles ?? [])
          .filter((tile) => closed.has(tile.id))
          .map((tile) => placeholder(tile, 2)),
      ],
    },
    brokenTiles: [
      ...drift.brokenTiles,
      ...[...closed].map((tileId) => ({
        tileId,
        reason: "dataset-unavailable" as const,
        missing: [],
        noAccess: true as const,
      })),
    ],
    brokenFilters: drift.brokenFilters.filter((name) => names.has(name)),
  };
}

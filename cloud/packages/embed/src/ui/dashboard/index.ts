/**
 * The dashboard renderer the app's dashboards and the embed's analyses share:
 *the view, its tiles (run on the server near the viewport), the
 * filter bar, the tile editor and the hooks behind them. Each host gives a
 * `DashboardSource`: the app's session routes, or the embed API with an end
 * user's token. `@hypequery/embed/internal/dashboard` exports this with
 * the editor's helpers; `internal/dashboard-lib/*` has the rest.
 */
export { DashboardView, type DashboardNoun } from "./dashboard-view";
export { DashboardSkeleton } from "./dashboard-skeleton";
export { DashboardTile, tileSpan, tileWidth, type DropSide, type TileDrag } from "./dashboard-tile";
export { FilterBar } from "./filter-bar";
export { BrokenTileNotice, TileData, tileHeight } from "./tile-body";
export { TileEditor, type TileEditorTab } from "./tile-editor/tile-editor";
export { AddTileButton } from "./tile-editor/add-tile-button";
export { TilePreview } from "./tile-editor/tile-preview";
export {
  buildTile,
  chartChoices,
  draftOf,
  draftQuery,
  missingFields,
  type TileDraft,
} from "./tile-editor/tile-draft";
export { ValueList } from "./filters/value-list";
export type { FilterGroup, FilterValue, ValueLoader } from "./filters/types";
export { useDashboard, type DashboardState } from "./use-dashboard";
export { forgetTileResults, tileRunKey, useTileResult } from "./use-tile-result";
export { VersionHistory } from "./versions";
export {
  DashboardSourceProvider,
  useDashboardSource,
  useMemoryLocation,
  type DashboardLocation,
  type DashboardSource,
  type TileRun,
  type TileRunBody,
  type TileSql,
  type TileSqlStatement,
} from "./source";
export type { AnalysisDocument, AnalysisTile, ChartDisplay } from "./lib/document";
export type { DashboardDatasetFields } from "./lib/field-catalog";
export type { DashboardDatasetFilters, DashboardFilterOption } from "./lib/filter-catalog";
export type {
  BrokenTile,
  DashboardPerson,
  DashboardRecord,
  DashboardResult,
  DashboardVersion,
} from "./lib/record";
export type { PivotTotals, ResultPage, TileResult } from "./lib/tile-result";
export { tileQuery, viewBody, type DashboardFilters } from "./lib/tile-query";
export {
  DashboardCard,
  DashboardPreview,
  editedLabel,
  tileCountLabel,
  type DashboardCardData,
  type DashboardCardLink,
} from "./library/dashboard-card";
export { DashboardCardMenu } from "./library/dashboard-card-menu";
export {
  DashboardCollection,
  initialDashboardTab,
  type DashboardTab,
} from "./library/dashboard-collection";
export {
  asCardResult,
  useDashboardCardActions,
  type CardActionResult,
  type DashboardCardApi,
} from "./library/use-card-actions";
export { AddToDashboardMenu, type PinnedDashboard } from "./library/add-to-dashboard";
export { dashboardOfAnswer, withAnswer, type PinnedAnswer } from "./lib/pin-answer";

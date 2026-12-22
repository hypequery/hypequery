"use client";

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { RiFullscreenExitLine as ExitPresent, RiRefreshLine as Refresh } from "@remixicon/react";
import { AnswerSourceProvider, CHART_KINDS, offers, type Row } from "../index";
import { Button, IconButton } from "../button";
import { Skeleton } from "../skeleton";
import { MAX_ANALYSIS_TILES, type AnalysisDocument, type AnalysisTile } from "./lib/document";
import { chartWithModel } from "./lib/chart-labels";
import type { DashboardDatasetFields } from "./lib/field-catalog";
import type { DashboardRecord } from "./lib/record";
import {
  dateRangeLabel,
  periodDays,
  comparesTotal,
  filterKeyLabel,
  isSharedGroup,
  ignoresDateRange,
  ownsDateFilter,
  sharedFilterKey,
  type SharedCondition,
  tileQuery,
  type DashboardDatasetFilters,
  type DashboardFilterOption,
  type SharedFilter,
} from "./lib/tile-query";
import { defaultView } from "./lib/view-state";
import { DashboardHeader } from "./dashboard-header";
import { DashboardActions, type DashboardActionLabels } from "./dashboard-actions";
import { SharedBy } from "./dashboard-sharing";
import { UpdatedAgo } from "./updated-ago";
import { DashboardTile, type DropSide } from "./dashboard-tile";
import { EventDashboardTile } from "./event-dashboard-tile";
import {
  MAX_EVENT_TILES,
  type EventTile,
  withEventTile,
  withEventTileChanged,
  withoutEventTile,
} from "./lib/event-tile";
import { FilterBar } from "./filter-bar";
import { DashboardSettings } from "./dashboard-settings";
import type { FilterGroup } from "./filters/types";
import { describeSharedFilter, describeTileFilter } from "./tile-editor/tile-filters-editor";
import { useDashboardView } from "./filters/use-dashboard-view";
import { valueLoader } from "./filters/value-loader";
import { BrokenTileNotice, TileData } from "./tile-body";
import { useDashboard } from "./use-dashboard";
import { CopyPresentLink } from "./copy-present-link";
import { usePresentMode } from "./use-present-mode";
import { AddTileButton } from "./tile-editor/add-tile-button";
import type { TileEditorTab } from "./tile-editor/tile-editor";
import { useTileFlip } from "./use-tile-flip";
import {
  DashboardSourceProvider,
  useMemoryLocation,
  type DashboardLocation,
  type DashboardSource,
  type TileRun,
} from "./source";
import { VersionHistory } from "./versions";
import { ErrorNotice } from "../error-notice";

/**
 * Zooming writes the dashboard's date range, which bounds each dataset's own
 * time: so only a tile grouped by a time grain over a dataset the range can
 * bound, and that neither ignores it nor bounds the same date itself, zooms.
 */
const zoomable = (
  catalog: DashboardDatasetFilters | undefined,
  tile: Pick<AnalysisTile, "chart" | "query" | "ignoreDateRange" | "ignoreDashboardFilters">,
) =>
  CHART_KINDS[tile.chart.type].zoomable &&
  Boolean(catalog?.dateFilter) &&
  tile.query.by !== undefined &&
  !ignoresDateRange(tile) &&
  !ownsDateFilter(tile, catalog);

/** The longest Print waits for tiles still running before printing what it has. */
const PRINT_WAIT_MS = 30_000;

/** How long since the last run before coming back to the page reruns the tiles. */
const RERUN_AFTER_MS = 30_000;

/** What a dashboard is called where it shows: the app's dashboards, or the embed's analyses. */
export type DashboardNoun = "dashboard" | "analysis";

/**
 * Who is looking: the app's members, who share with their project, or a
 * customer's own users in an embed, who have a team and no project.
 */
export type DashboardAudience = "members" | "end-users";

function actionLabels(noun: DashboardNoun, audience: DashboardAudience): DashboardActionLabels {
  return {
    menu: noun === "analysis" ? "Analysis actions" : "Dashboard actions",
    ...(audience === "end-users"
      ? { share: "Share with your team", duplicate: "Duplicate to edit" }
      : { share: "Share with the project", duplicate: "Duplicate as my own" }),
  };
}

function EmptyDashboard({
  addTile,
  readOnly,
  actions,
}: {
  addTile: ReactNode;
  readOnly: boolean;
  /** More ways to add tiles, e.g. the app's "Open chat". */
  actions?: ReactNode;
}) {
  if (readOnly)
    return (
      <div className="mx-auto max-w-md rounded-xl border border-dashed border-border px-6 py-10 text-center">
        <h2 className="text-lg font-semibold">No tiles yet</h2>
        <p className="mt-1 text-base leading-relaxed text-muted-foreground">
          Its owner hasn&apos;t added any tiles.
        </p>
      </div>
    );
  return (
    <div className="mx-auto max-w-md rounded-xl border border-dashed border-border px-6 py-10 text-center">
      <h2 className="text-lg font-semibold">No tiles yet</h2>
      <p className="mt-1 text-base leading-relaxed text-muted-foreground">
        Add a tile here, or ask the chat for one. Each tile reruns its query, so it stays live on
        Published.
      </p>
      <div className="mt-4 flex justify-center gap-2">
        {addTile}
        {actions}
      </div>
    </div>
  );
}

/**
 * A dashboard (design "the app · Dashboard with filters"), the one
 * renderer the app's dashboards and the embed's analyses share: its
 * tiles in an automatic grid, each run on the server by the host's
 * `source` as the viewer, with the viewer's date range and shared filters
 * (their own view, kept in `location`; the saved ones are the
 * default). Every number on screen comes from the rows a query returned.
 * Edits save against the revision they were made on; tiles Published can no
 * longer run are named, never queried. Only its owner edits it (decision
 * 0022 §5): one shared by someone else is read-only, says so, and offers
 * Duplicate where the source can.
 */
export function DashboardView({
  initial,
  source,
  published = false,
  catalog,
  fields = [],
  location: hostLocation,
  noun = "dashboard",
  audience = noun === "analysis" ? "end-users" : "members",
  headerActions,
  emptyActions,
  enteringTiles,
  onDuplicated,
  shareLink,
  lockedFilters,
  present: canPresent = true,
  print: canPrint = true,
  shortcuts = true,
  editable = true,
  revision,
  onOpenTileEditor,
}: {
  initial: DashboardRecord;
  /** Where tiles run and edits save: the app's session routes, or the embed API. */
  source: DashboardSource;
  /** The app: tiles it can't run name Published; unset in the embed. */
  published?: boolean;
  /** The filters each queryable dataset offers. */
  catalog: readonly DashboardDatasetFilters[];
  /** What the tile editor may pick: queryable datasets and their fields. */
  fields?: readonly DashboardDatasetFields[];
  /** Where the viewer's view lives: the app's URL; memory when absent. */
  location?: DashboardLocation;
  noun?: DashboardNoun;
  /** Whose words the sharing actions use; the app's members unless said. */
  audience?: DashboardAudience;
  /** Extra header actions for the owner, e.g. "Edit with chat". */
  headerActions?: ReactNode;
  /** More ways to fill an empty one, beside "Add tile", e.g. "Open chat". */
  emptyActions?: ReactNode;
  /** Tiles just added while the chat builds, by their order of arrival: they fade in. */
  enteringTiles?: ReadonlyMap<string, number>;
  /** The viewer duplicated it to edit: open the copy. */
  onDuplicated?: (id: string) => void;
  /** A link to it in the host's product; with it, "Copy link" once it's shared. */
  shareLink?: string | null;
  /** Filters the host's page applies to a dataset's tiles, as words, shown locked. */
  lockedFilters?: (dataset: string) => readonly string[];
  /** Present mode (full screen, read-only). */
  present?: boolean;
  /** "Print or save as PDF". */
  print?: boolean;
  /** F and ⇧F open and clear the filters; off where the page isn't the dashboard's own. */
  shortcuts?: boolean;
  /** Off to show the owner's dashboard read-only here too; others never edit it. */
  editable?: boolean;
  /**
   * The newest revision the host knows of, e.g. one the assistant just saved:
   * a newer one is read in place, after any running save, so an open editor
   * and the viewer's own edits stay.
   */
  revision?: number;
  /**
   * Opens the tile editor somewhere else (the app: its own page) instead of the
   * dialog: a tile's id and tab, or null for a new tile, with the viewer's
   * view as a query string so the editor sees the same dashboard filters.
   */
  onOpenTileEditor?: (target: {
    readonly tileId: string | null;
    readonly tab: TileEditorTab;
    readonly view: string;
    /** A new funnel or retention tile; a chart when absent. */
    readonly kind?: "funnel" | "retention";
  }) => void;
}) {
  const state = useDashboard(initial, source);
  const { dashboard } = state;
  const { refresh: readAgain } = state;
  useEffect(() => {
    if (revision !== undefined && revision > dashboard.revision) void readAgain();
    // Only a newer revision reads again; the read function changes every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [revision, dashboard.revision]);
  const owner = dashboard.mine;
  const memory = useMemoryLocation();
  const location = hostLocation ?? memory;
  const presenting = usePresentMode(location);
  const [defaultsOpen, setDefaultsOpen] = useState(false);
  // Version history (where the source keeps versions): an earlier version previews read-only.
  const [history, setHistory] = useState(false);
  const [viewing, setViewing] = useState<{
    readonly revision: number;
    readonly document: AnalysisDocument | null;
  } | null>(null);
  const preview = viewing?.document ?? null;
  const document = preview ?? dashboard.document;
  // Presenting and previewing are read-only for everyone, owner included.
  const canEdit = source.canEdit && editable && owner && !presenting.present && !viewing;
  // Versions are for whoever may edit it: restoring one is an edit.
  const versions = source.canEdit && editable && owner ? source.versions : undefined;
  const words = actionLabels(noun, audience);
  const [ranAt, setRanAt] = useState(() => Date.now());
  // When the viewer last asked for fresh numbers: tiles' results from before it run again.
  const [refreshedAt, setRefreshedAt] = useState(0);
  // Printing runs every tile, off screen too, and prints once none is still running.
  const [printing, setPrinting] = useState(false);
  const grid = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!printing) return;
    const started = Date.now();
    const timer = setInterval(() => {
      const running = grid.current?.querySelector(
        '[aria-label="Running the query"], [aria-busy="true"]',
      );
      if (running && Date.now() - started < PRINT_WAIT_MS) return;
      clearInterval(timer);
      setPrinting(false);
      window.print();
    }, 250);
    return () => clearInterval(timer);
  }, [printing]);
  const [rowsOf, setRowsOf] = useState<ReadonlyMap<string, readonly Row[] | null>>(new Map());
  const [dragging, setDragging] = useState<string | null>(null);
  // Where the dragged tile would land: its index in the dashboard once moved. The grid shows
  // it there while dragging, so the drop is what you see.
  const [landing, setLanding] = useState<number | null>(null);
  const refresh = () => {
    const at = Date.now();
    setRefreshedAt(at);
    setRanAt(at);
  };
  // Tiles rerun when the page comes back into view, so numbers are current when looked at.
  const lastRun = useRef(ranAt);
  useEffect(() => {
    lastRun.current = ranAt;
  }, [ranAt]);
  useEffect(() => {
    const rerun = () => {
      if (window.document.visibilityState !== "visible") return;
      if (Date.now() - lastRun.current < RERUN_AFTER_MS) return;
      const at = Date.now();
      setRefreshedAt(at);
      setRanAt(at);
    };
    window.addEventListener("focus", rerun);
    window.document.addEventListener("visibilitychange", rerun);
    return () => {
      window.removeEventListener("focus", rerun);
      window.document.removeEventListener("visibilitychange", rerun);
    };
  }, []);
  const busy = state.saving || state.stale;
  const defaults = useMemo(
    () => defaultView({ filters: document.filters, dateRange: document.dateRange }),
    [document.filters, document.dateRange],
  );
  const { view, setView, showDefault } = useDashboardView(defaults, location);
  const showVersion = (revision: number | null) => {
    if (revision === null || !versions) return setViewing(null);
    setViewing({ revision, document: null });
    versions.read(dashboard.id, revision).then(
      (read) =>
        setViewing((current) =>
          current?.revision === revision ? { revision, document: read } : current,
        ),
      () => setViewing(null),
    );
  };
  const restoreVersion = () => {
    if (!viewing || !preview) return;
    void (source.restore ? state.restore(viewing.revision) : state.replace(preview)).then(() =>
      setViewing(null),
    );
  };

  const byDataset = new Map(catalog.map((entry) => [entry.dataset, entry]));
  const used = [...new Set(document.tiles.flatMap((tile) => byDataset.get(tile.dataset) ?? []))];
  // One option per name (the first dataset's), but each dataset lists every filter it has.
  const options = new Map<string, DashboardFilterOption>();
  const groups: FilterGroup[] = [];
  for (const entry of used) {
    for (const option of entry.filters)
      if (!options.has(option.name)) options.set(option.name, option);
    const offered = entry.filters.filter(
      // The dataset's own time is what the date range covers; a filter with no conditions can't be set.
      (option) => option.name !== entry.dateFilter && option.operators.length > 0,
    );
    const label = fields.find((item) => item.dataset === entry.dataset)?.label;
    if (offered.length)
      groups.push({ dataset: entry.dataset, ...(label ? { label } : {}), options: offered });
  }
  // An earlier version's tiles are checked when they run, not here.
  const broken = new Map(
    (preview ? [] : (dashboard.brokenTiles ?? [])).map((item) => [item.tileId, item]),
  );
  const locked = [
    ...new Set(
      lockedFilters
        ? [...new Set(document.tiles.map((tile) => tile.dataset))].flatMap(lockedFilters)
        : [],
    ),
  ];
  const now = new Date(ranAt);
  const filterLabel = (name: string) => options.get(name)?.label ?? name;
  // The tiles in the order shown: while dragging, with the dragged one where it would land.
  const shownOrder = (() => {
    const moving = document.tiles.find((tile) => tile.id === dragging);
    if (!moving || landing === null) return document.tiles;
    const rest = document.tiles.filter((tile) => tile !== moving);
    return [...rest.slice(0, landing), moving, ...rest.slice(landing)];
  })();
  // Tiles glide to their new places as the order or a size changes.
  useTileFlip(
    grid,
    shownOrder.map((tile) => `${tile.id}:${JSON.stringify(tile.layout ?? null)}`).join("|"),
  );
  /**
   * The dragged tile moves past another once the pointer crosses that tile's
   * middle in the direction of travel, so tiles of different sizes don't
   * swap back and forth under the pointer.
   */
  function dragOver(tileId: string, side: DropSide) {
    if (!dragging || tileId === dragging) return;
    const at = shownOrder.findIndex((tile) => tile.id === tileId);
    const current = shownOrder.findIndex((tile) => tile.id === dragging);
    const rest = shownOrder.filter((tile) => tile.id !== dragging);
    const target = rest.findIndex((tile) => tile.id === tileId);
    const next =
      at > current && side === "after"
        ? target + 1
        : at < current && side === "before"
          ? target
          : current;
    if (next !== current) setLanding(next);
  }
  function drop() {
    const from = document.tiles.findIndex((tile) => tile.id === dragging);
    // A move dropped while a save runs waits for it, rather than being lost.
    if (dragging && landing !== null && from !== -1 && landing !== from)
      void state.edit({ op: "move_tile", tileId: dragging, position: landing });
    setDragging(null);
    setLanding(null);
  }
  const addTile = canEdit ? (
    <AddTileButton
      fields={fields}
      catalog={catalog}
      {...(document.display ? { defaults: document.display } : {})}
      dashboardFilters={{ view, pinned: document.pinnedFilters ?? [], label: filterLabel }}
      disabled={busy || document.tiles.length >= MAX_ANALYSIS_TILES}
      onAdd={(tile) => state.edit({ op: "add_tile", tile })}
      {...(onOpenTileEditor
        ? {
            onOpen: (kind: "chart" | "funnel" | "retention") =>
              onOpenTileEditor({
                tileId: null,
                tab: "data",
                view: location.search,
                ...(kind === "chart" ? {} : { kind }),
              }),
          }
        : {})}
      // Funnels and retention, where the host can run them.
      {...(source.runEventTile
        ? {
            onAddEvent: (tile: Omit<EventTile, "id">) =>
              state.apply((current) => withEventTile(current, tile)),
            eventsDisabledReason:
              (document.eventTiles?.length ?? 0) >= MAX_EVENT_TILES
                ? `A dashboard takes at most ${MAX_EVENT_TILES} funnels and retention tiles.`
                : null,
          }
        : {})}
    />
  ) : null;

  const refreshButton = (
    <IconButton
      type="button"
      variant="ghost"
      tooltip="Refresh all tiles"
      className="size-8 print:hidden [&_svg]:size-4"
      onClick={refresh}
    >
      <Refresh aria-hidden />
    </IconButton>
  );

  /** Dragging across a time axis narrows the date range to those periods. */
  const zoom = (from: string, to: string, grain: AnalysisTile["query"]["by"]) => {
    const days = periodDays(from, to, grain);
    if (days) setView({ ...view, dateRange: days });
  };
  /** Clicking a category filters the dashboard by it, where a filter reads that field. */
  const select = (field: string, value: string) => {
    const option = [...options.values()].find(
      (item) =>
        item.field === field && (item.operators.includes("eq") || item.operators.includes("in")),
    );
    if (!option) return;
    // The bar's own chip for the filter; an "any of" group that reads it stays as it is.
    const plain = (filter: SharedFilter) => !isSharedGroup(filter) && filter.filter === option.name;
    const current = view.filters.find(plain) as SharedCondition | undefined;
    const values =
      current && "value" in current
        ? (Array.isArray(current.value) ? current.value : [current.value]).map(String)
        : [];
    const next = values.includes(value)
      ? values.filter((item) => item !== value)
      : [...values, value];
    const typed = (text: string) =>
      option.type === "number" ? Number(text) : option.type === "boolean" ? text === "true" : text;
    const filter: SharedCondition | null = !next.length
      ? null
      : next.length === 1 || !option.operators.includes("in")
        ? { filter: option.name, operator: "eq", value: typed(next.at(-1)!) }
        : { filter: option.name, operator: "in", value: next.map(typed) };
    const others = view.filters.filter((item) => !plain(item));
    setView({ ...view, filters: filter ? [...others, filter] : others });
  };
  const clickable = (field: string | undefined) =>
    Boolean(field) &&
    [...options.values()].some(
      (item) =>
        item.field === field && (item.operators.includes("eq") || item.operators.includes("in")),
    );

  return (
    <DashboardSourceProvider source={source}>
      <div
        data-print-root
        className={
          presenting.present
            ? // Over the app's header, rail and chat: the dashboard alone on the screen.
              "fixed inset-0 z-50 flex min-h-0 bg-background"
            : "flex min-h-0 flex-1"
        }
      >
        <div className="flex min-w-0 flex-1 flex-col">
          <DashboardHeader
            title={document.title}
            canEdit={canEdit}
            busy={busy}
            onRename={(title) => state.edit({ op: "rename", title })}
            label={noun === "analysis" ? "Analysis title" : "Dashboard title"}
            meta={
              <>
                {presenting.present || owner ? null : <SharedBy owner={dashboard.createdBy} />}
                <UpdatedAgo at={ranAt} />
              </>
            }
          >
            {presenting.present ? (
              <>
                {refreshButton}
                {presenting.link ? <CopyPresentLink link={presenting.link} /> : null}
                <Button type="button" size="sm" variant="outline" onClick={presenting.exit}>
                  <ExitPresent aria-hidden />
                  Exit
                </Button>
              </>
            ) : (
              <>
                {owner ? headerActions : null}
                {viewing ? null : addTile}
                {refreshButton}
                <DashboardActions
                  disabled={busy}
                  labels={words}
                  {...(canPresent ? { onPresent: presenting.enter } : {})}
                  {...(canPrint ? { onPrint: () => setPrinting(true) } : {})}
                  {...(canEdit && source.setShared
                    ? { shared: dashboard.shared, onShare: state.setShared }
                    : {})}
                  {...(canEdit ? { onDefaults: () => setDefaultsOpen(true) } : {})}
                  {...(owner && dashboard.shared && shareLink
                    ? { onCopyLink: () => navigator.clipboard.writeText(shareLink) }
                    : {})}
                  {...(versions
                    ? {
                        onHistory: () => {
                          setHistory(!history);
                          setViewing(null);
                        },
                      }
                    : {})}
                  {...(source.canEdit && !owner && source.duplicate
                    ? {
                        onDuplicate: () =>
                          void state.duplicate().then((id) => {
                            if (id) onDuplicated?.(id);
                          }),
                      }
                    : {})}
                />
              </>
            )}
          </DashboardHeader>
          {canEdit ? (
            <DashboardSettings
              open={defaultsOpen}
              onOpenChange={setDefaultsOpen}
              display={document.display}
              onDisplay={(display) => state.edit({ op: "set_display", display: display ?? null })}
            />
          ) : null}
          <main className="@container min-h-0 flex-1 space-y-4 overflow-y-auto px-4 py-4 [scrollbar-gutter:stable] sm:px-6">
            {state.stale ? (
              <div className="flex flex-wrap items-center gap-3">
                <ErrorNotice
                  message={`Someone changed this ${noun} since you opened it. Reload to see their changes; your last edit wasn't saved.`}
                  className="flex-1"
                />
                <Button type="button" size="sm" onClick={() => void state.reload()}>
                  Reload
                </Button>
              </div>
            ) : state.error ? (
              <div className="flex flex-wrap items-center gap-3">
                <ErrorNotice message={state.error} className="flex-1" />
                <Button type="button" variant="ghost" size="sm" onClick={state.dismissError}>
                  Dismiss
                </Button>
              </div>
            ) : null}
            {history && versions ? (
              <VersionHistory
                dashboardId={dashboard.id}
                versions={versions}
                current={dashboard.revision}
                viewing={viewing?.revision ?? null}
                onView={showVersion}
              />
            ) : null}
            {viewing ? (
              <div
                role="status"
                className="flex flex-wrap items-center gap-2 rounded-lg bg-accent-soft px-3 py-2 text-base"
              >
                <span className="min-w-[12rem] flex-1">
                  Viewing version {viewing.revision}. It runs on today&apos;s data.
                </span>
                {versions ? (
                  <Button
                    type="button"
                    size="sm"
                    className="h-7 px-2.5"
                    disabled={!preview || busy}
                    onClick={restoreVersion}
                  >
                    Restore this version
                  </Button>
                ) : null}
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-7 px-2.5"
                  onClick={() => setViewing(null)}
                >
                  Back to current
                </Button>
              </div>
            ) : null}
            <FilterBar
              view={view}
              defaults={defaults}
              groups={groups}
              options={[...options.values()]}
              dateApplies={used.some((entry) => entry.dateFilter)}
              brokenFilters={dashboard.brokenFilters ?? []}
              loadValues={valueLoader(source.answers, used, view, now)}
              now={now}
              saving={busy}
              onViewChange={setView}
              onSaveDefault={
                canEdit
                  ? () =>
                      void state.saveDefaultView(view).then((saved) => {
                        // The view is the default now, so the link needn't carry it.
                        if (saved) showDefault();
                      })
                  : undefined
              }
              pinned={document.pinnedFilters ?? []}
              // Its owner takes a pinned filter off for everyone; others only hide it.
              {...(canEdit
                ? {
                    onUnpin: (name: string) =>
                      void state.edit({ op: "unpin_filter", filter: name }),
                  }
                : {})}
              locked={locked}
              shortcuts={shortcuts}
            />
            {viewing && !preview ? (
              <Skeleton className="h-48" />
            ) : document.tiles.length === 0 && !document.eventTiles?.length ? (
              <EmptyDashboard addTile={addTile} readOnly={!owner} actions={emptyActions} />
            ) : (
              <AnswerSourceProvider source={source.answers}>
                <div
                  ref={grid}
                  data-slot="dashboard-grid"
                  // A drop anywhere on the grid, gaps included, lands where the grid shows it.
                  onDragOver={dragging ? (event) => event.preventDefault() : undefined}
                  onDrop={
                    dragging
                      ? (event) => {
                          event.preventDefault();
                          drop();
                        }
                      : undefined
                  }
                  // items-start: each tile is as tall as its own content, not its row's tallest.
                  // relative: a tile being resized draws its new size over the grid.
                  className="relative grid grid-cols-1 items-start gap-3 @lg:grid-cols-2 @3xl:grid-cols-4 print:grid-cols-2"
                >
                  {shownOrder.map((tile) => {
                    const index = document.tiles.indexOf(tile);
                    const unrunnable = broken.get(tile.id);
                    const run = tileQuery(tile, view, byDataset.get(tile.dataset), now);
                    const keyLabel = (key: string) => filterKeyLabel(key, filterLabel);
                    // An "any of" group reads like one filter: "Country or Language filter doesn't apply".
                    const skipped = run.skipped.map(keyLabel);
                    const overridden = [
                      // The chart's own dates win over the range.
                      ...(run.dateOverridden ? ["Date range"] : []),
                      ...run.overridden.map(keyLabel),
                    ];
                    const refused = run.refused.map(keyLabel);
                    // A tile ignoring every dashboard filter says so once, not filter by filter.
                    const ignored = tile.ignoreDashboardFilters
                      ? []
                      : [
                          ...(view.dateRange && tile.ignoreDateRange ? ["Date range"] : []),
                          ...run.ignored.map(keyLabel),
                        ];
                    const notes = [
                      view.dateRange &&
                      !unrunnable &&
                      !run.appliesDate &&
                      !run.dateOverridden &&
                      !ignoresDateRange(tile)
                        ? "date range doesn't apply"
                        : null,
                      tile.ignoreDashboardFilters && (view.dateRange || view.filters.length)
                        ? "dashboard filters turned off for this chart"
                        : null,
                      skipped.length
                        ? `${skipped.join(", ")} filter${skipped.length > 1 ? "s don't" : " doesn't"} apply`
                        : null,
                      overridden.length ? `${overridden.join(", ")} set by this chart` : null,
                      // Say why a filter that exists here still didn't narrow the tile.
                      refused.length
                        ? `${refused.join(", ")} can't be compared that way here`
                        : null,
                      ignored.length ? `${ignored.join(", ")} turned off for this chart` : null,
                      // A number compares one range with the one before: it needs a range.
                      tile.compare && comparesTotal(tile) && !view.dateRange
                        ? "set a date range to compare"
                        : null,
                    ].filter(Boolean);
                    // What narrowed this tile from the dashboard, as words, for its header.
                    const narrowedBy = [
                      ...(lockedFilters?.(tile.dataset) ?? []),
                      ...(run.appliesDate && view.dateRange
                        ? [dateRangeLabel(view.dateRange)]
                        : []),
                      ...run.applied.flatMap((key) => {
                        const filter = view.filters.find((item) => sharedFilterKey(item) === key);
                        return filter ? [describeSharedFilter(filter, filterLabel)] : [];
                      }),
                    ];
                    const own = (tile.query.filters ?? []).map((filter) =>
                      describeTileFilter(filter, (name) => filterLabel(name)),
                    );
                    const chart = chartWithModel(tile, fields, document.display);
                    // An earlier version's tiles aren't saved as they are: they run as drafts.
                    const tileRun: TileRun = preview
                      ? { kind: "preview", display: document.display, view }
                      : { kind: "saved", dashboardId: dashboard.id, view };
                    // Clicking a category filters the dashboard, where the chart's kind allows it.
                    const axisField = CHART_KINDS[chart.type].selectable ? chart.x : undefined;
                    return (
                      <DashboardTile
                        key={tile.id}
                        tile={tile}
                        index={index}
                        count={document.tiles.length}
                        canEdit={canEdit}
                        busy={busy}
                        note={notes.length ? notes.join(" · ") : null}
                        filterNote={own.length ? own.join(" · ") : null}
                        narrowedBy={narrowedBy}
                        dashboardFilters={{
                          view,
                          pinned: document.pinnedFilters ?? [],
                          label: filterLabel,
                        }}
                        fields={fields}
                        catalog={catalog}
                        defaults={document.display}
                        broken={Boolean(unrunnable)}
                        rows={rowsOf.get(tile.id) ?? null}
                        canExport={source.canExport}
                        {...(source.download && !preview
                          ? {
                              download: (format: "csv" | "xlsx") =>
                                source.download!(dashboard.id, tile, view, format),
                            }
                          : {})}
                        {...(enteringTiles?.has(tile.id)
                          ? { enterDelayMs: enteringTiles.get(tile.id)! * 90 }
                          : {})}
                        // Drag and resize stay while a save runs; an edit made then saves after it.
                        {...(canEdit
                          ? {
                              drag: {
                                dragging: dragging === tile.id,
                                onStart: () => {
                                  setDragging(tile.id);
                                  setLanding(index);
                                },
                                onOver: (side) => dragOver(tile.id, side),
                                onEnd: () => {
                                  setDragging(null);
                                  setLanding(null);
                                },
                              },
                            }
                          : {})}
                        onEdit={state.edit}
                        {...(onOpenTileEditor
                          ? {
                              onOpenEditor: (tab: TileEditorTab) =>
                                onOpenTileEditor({ tileId: tile.id, tab, view: location.search }),
                            }
                          : {})}
                      >
                        {unrunnable ? (
                          <BrokenTileNotice tile={tile} broken={unrunnable} published={published} />
                        ) : (
                          <TileData
                            tile={tile}
                            run={tileRun}
                            // The server reads the tile as saved: an edit waits for its save.
                            paused={state.saving}
                            eager={presenting.present || printing}
                            refreshedAt={refreshedAt}
                            chart={chart}
                            onRows={(rows) =>
                              setRowsOf((current) =>
                                current.get(tile.id) === rows
                                  ? current
                                  : new Map(current).set(tile.id, rows),
                              )
                            }
                            {...(zoomable(byDataset.get(tile.dataset), tile)
                              ? { onZoom: zoom }
                              : {})}
                            {...(clickable(axisField) ? { onSelect: select } : {})}
                            {...(canEdit && offers(chart.type, "table")
                              ? {
                                  onTableChange: (table) =>
                                    state.edit({
                                      op: "update_tile_chart",
                                      tileId: tile.id,
                                      chart: { table },
                                    }),
                                }
                              : {})}
                          />
                        )}
                      </DashboardTile>
                    );
                  })}
                  {/* AN-V3: funnel and retention tiles, after the dataset tiles. */}
                  {(document.eventTiles ?? []).map((tile) => (
                    <EventDashboardTile
                      key={tile.id}
                      tile={tile}
                      dashboardId={preview ? null : dashboard.id}
                      source={source}
                      hasDashboardFilters={Boolean(view.dateRange) || view.filters.length > 0}
                      eager={presenting.present || printing}
                      {...(canEdit
                        ? {
                            onRemove: () => void state.replace(withoutEventTile(document, tile.id)),
                            // Changed in the event editor, where the host can run it.
                            ...(source.runEventTile
                              ? {
                                  editor: {
                                    fields,
                                    catalog,
                                    onSave: (next: Omit<EventTile, "id">) =>
                                      state.apply((current) =>
                                        withEventTileChanged(current, tile.id, next),
                                      ),
                                    ...(onOpenTileEditor
                                      ? {
                                          onOpen: () =>
                                            onOpenTileEditor({
                                              tileId: tile.id,
                                              tab: "data",
                                              view: location.search,
                                            }),
                                        }
                                      : {}),
                                  },
                                }
                              : {}),
                          }
                        : {})}
                    />
                  ))}
                </div>
              </AnswerSourceProvider>
            )}
          </main>
        </div>
      </div>
    </DashboardSourceProvider>
  );
}

"use client";
import { RiDeleteBinLine as Remove, RiPencilLine as Edit } from "@remixicon/react";
import { useState } from "react";
import { IconButton } from "../button";
import { ChartSkeleton } from "../charts/skeleton";
import { EventAnalysisView } from "../charts/event-analysis";
import { useEventAnalysisData } from "../event-answer-card";
import { QueryError } from "../query-error";
import { useNearViewport } from "../use-near-viewport";
import { cn } from "../utils";
import type { EventTile } from "./lib/event-tile";
import type { DashboardDatasetFields } from "./lib/field-catalog";
import type { DashboardDatasetFilters } from "./lib/filter-catalog";
import type { DashboardSource } from "./source";
import { BARE_HEADER } from "./dashboard-tile";
import { EventTileEditor } from "./tile-editor/event-tile-editor";

/**
 * A funnel or retention tile on a dashboard (AN-V3). It runs as the viewer
 * through the host's `runEventTile` (the app: the saved tile, read by the
 * server), and draws the same view as the chat's answer card. The
 * dashboard's filters and date range don't narrow it: the operation carries
 * its own bounded range, which the tile's note says.
 */

const SPANS: Record<1 | 2 | 3 | 4, string> = {
  1: "col-span-1",
  2: "col-span-1 @lg:col-span-2",
  3: "col-span-1 @lg:col-span-2 @3xl:col-span-3",
  4: "col-span-1 @lg:col-span-2 @3xl:col-span-4",
};

export function EventDashboardTile({
  tile,
  dashboardId,
  source,
  hasDashboardFilters,
  eager = false,
  onRemove,
  editor,
}: {
  readonly tile: EventTile;
  /** The saved dashboard it's on; none for an earlier version, which runs as a preview. */
  readonly dashboardId: string | null;
  readonly source: DashboardSource;
  /** The viewer narrowed the dashboard, which this tile doesn't follow: say so. */
  readonly hasDashboardFilters: boolean;
  /** Run without waiting for the viewport, e.g. presenting or printing. */
  readonly eager?: boolean;
  /** Removes the tile; only for an owner who can edit. */
  readonly onRemove?: () => void;
  /** "Edit tile" opens the event tile editor; only for an owner who can edit. */
  readonly editor?: {
    readonly fields: readonly DashboardDatasetFields[];
    readonly catalog?: readonly DashboardDatasetFilters[];
    /** Resolves false when it didn't save, which keeps the editor open. */
    readonly onSave: (tile: Omit<EventTile, "id">) => void | Promise<unknown>;
    /** Opens the editor somewhere else, e.g. the app's own page for it, instead of the dialog. */
    readonly onOpen?: () => void;
  };
}) {
  const [editing, setEditing] = useState(false);
  const [element, setElement] = useState<HTMLElement | null>(null);
  const visible = useNearViewport(element, { live: true }) || eager;
  const runEventTile = source.runEventTile;
  const { rows, error, requestId, loading, retry } = useEventAnalysisData({
    key: ["tile", dashboardId, tile.id, tile.dataset, tile.operation],
    run: runEventTile && ((signal) => runEventTile(dashboardId, tile, signal)),
    enabled: visible,
  });
  const height = tile.layout?.h === 2 ? 440 : 220;
  const bare = Boolean(tile.hideTitle) && !hasDashboardFilters;
  return (
    <section
      ref={setElement}
      data-slot="dashboard-tile"
      data-tile-kind={tile.operation.kind}
      data-tile-id={tile.id}
      aria-label={tile.title}
      className={cn(
        "group/tile relative flex min-w-0 flex-col overflow-hidden rounded-xl border border-border bg-card break-inside-avoid",
        SPANS[tile.layout?.w ?? 2],
      )}
    >
      <header className={cn("flex items-start gap-1 px-3.5 pt-3", bare && BARE_HEADER)}>
        <div className="flex min-h-7 min-w-0 flex-1 flex-col justify-center">
          {tile.hideTitle ? null : (
            <h3 className="truncate text-lg font-semibold text-foreground">{tile.title}</h3>
          )}
          {hasDashboardFilters ? (
            <p className="truncate text-xs text-muted-foreground">
              {tile.operation.kind === "funnel" ? "Funnel" : "Retention"} keeps its own range and
              filters
            </p>
          ) : null}
        </div>
        {editor ? (
          <IconButton
            type="button"
            variant="ghost"
            tooltip="Edit tile"
            aria-label="Edit tile"
            onClick={() => (editor.onOpen ? editor.onOpen() : setEditing(true))}
            className="size-7 text-muted-foreground opacity-0 group-hover/tile:opacity-100 focus-visible:opacity-100 [&_svg]:size-3.5 print:hidden"
          >
            <Edit aria-hidden />
          </IconButton>
        ) : null}
        {onRemove ? (
          <IconButton
            type="button"
            variant="ghost"
            tooltip="Remove tile"
            aria-label="Remove tile"
            onClick={onRemove}
            className="size-7 text-muted-foreground opacity-0 group-hover/tile:opacity-100 [&_svg]:size-3.5 print:hidden"
          >
            <Remove aria-hidden />
          </IconButton>
        ) : null}
      </header>
      <div className={cn("min-w-0 flex-1 bg-card px-3.5 pb-3", bare ? "pt-3" : "pt-2")}>
        {loading ? (
          <ChartSkeleton type={tile.operation.kind === "funnel" ? "funnel" : "heatmap"} />
        ) : error || !rows ? (
          <QueryError message={error} requestId={requestId} onRetry={retry} height={height} />
        ) : rows.length === 0 ? (
          <p className="py-6 text-center text-base text-muted-foreground">No rows matched.</p>
        ) : (
          <EventAnalysisView
            operation={tile.operation}
            rows={rows}
            title={tile.title}
            height={height}
          />
        )}
      </div>
      {editor && !editor.onOpen ? (
        <EventTileEditor
          open={editing}
          onOpenChange={setEditing}
          fields={editor.fields}
          {...(editor.catalog ? { catalog: editor.catalog } : {})}
          initial={tile}
          onSave={editor.onSave}
        />
      ) : null}
    </section>
  );
}

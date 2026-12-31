"use client";

import { useId, useRef, useState, type ReactNode } from "react";
import { RiDraggable as Grip, RiFilter3Line as FilterIcon } from "@remixicon/react";
import { ChartTypeMenu, ExportMenu, viewsFor, type Row } from "../index";
import { Button } from "../button";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "../tooltip";
import type { AnalysisTile, ChartDisplay } from "./lib/document";
import type { DashboardEdit } from "./lib/edits";
import type { DashboardDatasetFields } from "./lib/field-catalog";
import { DASHBOARD_PALETTES, themeCss, type PaletteKey } from "./lib/theme";
import { comparesTotal, takesCompare, type DashboardDatasetFilters } from "./lib/tile-query";
import { cn } from "../utils";
import { InlineTitle } from "./inline-title";
import { dropSide, type TileDrag } from "./tile-drag";
import { TileEditor, type TileEditorTab } from "./tile-editor/tile-editor";
import type { DashboardFiltersInView } from "./tile-editor/tile-filters-editor";
import { TileMenu } from "./tile-menu";
import { tileWidth, useTileResize, WIDTHS, type Width } from "./use-tile-resize";

// Kept importable from the tile.
export { tileWidth } from "./use-tile-resize";
export type { DropSide, TileDrag } from "./tile-drag";

/** Four columns on large screens, two on small ones (wider tiles clamp), one on phones. */
/**
 * By the grid's own width (container queries), not the window's: a dashboard
 * fills a page or sits in the chat's side pane with the same layout rules.
 */
const SPANS: Record<Width, string> = {
  1: "col-span-1",
  2: "col-span-1 @lg:col-span-2",
  3: "col-span-1 @lg:col-span-2 @3xl:col-span-3",
  4: "col-span-1 @lg:col-span-2 @3xl:col-span-4",
};

/** A tile's header with nothing to say: out of the flow, so the chart takes its place under the controls. */
export const BARE_HEADER =
  "pointer-events-none absolute inset-x-0 top-0 z-10 [&>*]:pointer-events-auto";

/** Where a tile sits in the grid. */
export function tileSpan(tile: Pick<AnalysisTile, "chart" | "layout">) {
  return SPANS[tileWidth(tile)];
}

/** A tile's own palette, as a stylesheet for just this tile. */
function TilePalette({
  display,
  selector,
}: {
  display: ChartDisplay | undefined;
  selector: string;
}) {
  const palette = display?.palette;
  if (!palette || !(palette in DASHBOARD_PALETTES)) return null;
  return <style>{themeCss({ palette: palette as PaletteKey, custom: null }, selector)}</style>;
}

/**
 * A tile's frame: its title, then its chart switch and menu (shown on hover
 * or focus, always on touch) around the body (data, or why it can't run).
 * The owner drags it by its grip to reorder and by its corner to resize.
 */
export function DashboardTile({
  tile,
  index,
  count,
  canEdit,
  busy,
  note,
  filterNote,
  narrowedBy = [],
  dashboardFilters,
  fields,
  catalog,
  defaults,
  broken = false,
  enterDelayMs,
  rows,
  download,
  canExport = true,
  drag,
  onEdit,
  onOpenEditor,
  children,
}: {
  tile: AnalysisTile;
  index: number;
  count: number;
  canEdit: boolean;
  busy: boolean;
  /** A quiet line under the title, e.g. that the date range doesn't apply. */
  note?: string | null;
  /** The tile's own filters, as words, e.g. "Plan is pro". */
  filterNote?: string | null;
  /** The dashboard filters (and date range) that narrowed it, as words. */
  narrowedBy?: readonly string[];
  /** The dashboard's filters as the viewer sees them, for the editor's Filters tab. */
  dashboardFilters?: DashboardFiltersInView;
  /** The live contract's member-queryable fields; with them, "Edit tile" opens the tile editor. */
  fields?: readonly DashboardDatasetFields[];
  /** The filters each dataset offers, for the tile's own filters. */
  catalog?: readonly DashboardDatasetFilters[];
  /** The dashboard's display defaults, for the editor's preview. */
  defaults?: ChartDisplay;
  /** Published can't run it, so there is no chart to switch; Edit tile fixes it. */
  broken?: boolean;
  /** Fades the tile in after this delay: it was just added while the chat builds. */
  enterDelayMs?: number;
  /** The rows the tile drew: its picture's, and its downloads' without `download`. */
  rows?: readonly Row[] | null;
  /** The tile's whole result as a file, built by the server. */
  download?: (format: "csv" | "xlsx") => Promise<void>;
  /** Off where downloads aren't allowed, e.g. by the embed's permission set. */
  canExport?: boolean;
  /** Reordering by dragging, where the owner may. */
  drag?: TileDrag;
  /** Resolves whether the edit saved, where the page knows. */
  onEdit: (edit: DashboardEdit) => unknown;
  /** Opens the tile editor somewhere else, e.g. the app's own page for it, instead of the dialog. */
  onOpenEditor?: (tab: TileEditorTab) => void;
  children: ReactNode;
}) {
  const [renaming, setRenaming] = useState(false);
  const [changing, setChanging] = useState<TileEditorTab | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [switchOpen, setSwitchOpen] = useState(false);
  const section = useRef<HTMLElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const resize = useTileResize(tile, section, onEdit);
  const id = useId().replace(/[^A-Za-z0-9_-]/g, "");
  // A chart the rules would draw differently still shows as what it is.
  const choices = viewsFor(tile.query, tile.chart.type);
  const sized = resize.preview;
  const hidden = Boolean(tile.hideTitle) && !renaming;
  const bare = hidden && !filterNote && !note;
  const label = (field: string) => tile.chart.labels?.[field] ?? field;
  return (
    <section
      ref={section}
      aria-label={tile.title}
      data-slot="dashboard-tile"
      data-tile={id}
      data-tile-id={tile.id}
      onDragOver={
        drag
          ? (event) => {
              event.preventDefault();
              drag.onOver(dropSide(event.currentTarget, event.clientX, event.clientY));
            }
          : undefined
      }
      className={cn(
        "group/tile relative flex min-w-0 flex-col overflow-hidden rounded-xl border border-border bg-card break-inside-avoid",
        tileSpan(tile),
        enterDelayMs !== undefined && "animate-fade-slide-in",
        // Where the dragged tile will land: a dashed, faded stand-in.
        drag?.dragging && "opacity-50 outline-2 outline-offset-2 outline-dashed outline-accent",

        // While resizing it sits above its neighbours, so its new size can show over them.
        sized && "z-20 overflow-visible",
      )}
      style={{
        ...(enterDelayMs ? { animationDelay: `${enterDelayMs}ms` } : {}),
      }}
    >
      <TilePalette display={tile.chart.display} selector={`[data-tile="${id}"]`} />
      <header className={cn("flex items-start gap-1 px-3.5 pt-3", bare && BARE_HEADER)}>
        {drag ? (
          <span
            draggable
            role="button"
            tabIndex={-1}
            aria-label={`Drag ${tile.title} to reorder`}
            title="Drag to reorder"
            onDragStart={(event) => {
              event.dataTransfer.effectAllowed = "move";
              event.dataTransfer.setData("text/plain", tile.id);
              if (section.current) event.dataTransfer.setDragImage(section.current, 16, 16);
              drag.onStart();
            }}
            onDragEnd={drag.onEnd}
            // In the tile's left padding, out of the header's flow: the title lines up with the
            // content under it whether the grip shows or not.
            className="absolute top-3.5 left-0 flex h-5 w-3.5 cursor-grab items-center justify-center text-muted-foreground opacity-0 transition-opacity group-hover/tile:opacity-100 active:cursor-grabbing print:hidden [@media(hover:none)]:hidden"
          >
            <Grip aria-hidden className="size-3.5" />
          </span>
        ) : null}
        <div
          className={cn("flex min-h-7 min-w-0 flex-1 flex-col justify-center", bare && "invisible")}
        >
          {renaming ? (
            <InlineTitle
              label="Tile title"
              value={tile.title}
              className="h-7 text-lg font-semibold"
              onDone={(title) => {
                setRenaming(false);
                if (title && title !== tile.title)
                  onEdit({ op: "rename_tile", tileId: tile.id, title });
              }}
            />
          ) : hidden ? null : (
            <div className="flex min-w-0 items-center gap-1.5">
              <h2
                className="truncate text-lg font-semibold text-foreground"
                title={`${tile.title} (from ${tile.dataset})`}
              >
                {tile.title}
              </h2>
              {narrowedBy.length ? (
                // Which dashboard filters narrowed this tile: a count, and the list on hover or focus.
                <TooltipProvider delayDuration={250}>
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <span
                        tabIndex={0}
                        aria-label={`Narrowed by ${narrowedBy.join(", ")}`}
                        className="inline-flex shrink-0 items-center gap-0.5 rounded px-1 text-xs text-muted-foreground outline-none hover:bg-accent-soft focus-visible:ring-2 focus-visible:ring-ring"
                      >
                        <FilterIcon aria-hidden className="size-3" />
                        {narrowedBy.length}
                      </span>
                    </TooltipTrigger>
                    <TooltipContent side="bottom" className="max-w-64 text-base">
                      <p className="mb-0.5 font-medium">Narrowed by the dashboard</p>
                      <ul>
                        {narrowedBy.map((item) => (
                          <li key={item}>{item}</li>
                        ))}
                      </ul>
                    </TooltipContent>
                  </Tooltip>
                </TooltipProvider>
              ) : null}
            </div>
          )}
          {filterNote ? (
            canEdit && fields ? (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="-ml-1 h-auto min-w-0 justify-start gap-1 px-1 py-0 text-left text-xs font-normal text-muted-foreground hover:text-foreground [&_svg]:size-3"
                title="This tile's own filters"
                onClick={() => setChanging("filters")}
              >
                <FilterIcon aria-hidden className="shrink-0" />
                <span className="truncate">{filterNote}</span>
              </Button>
            ) : (
              <p className="flex min-w-0 items-center gap-1 text-xs text-muted-foreground">
                <FilterIcon aria-hidden className="size-3 shrink-0" />
                <span className="truncate">{filterNote}</span>
              </p>
            )
          ) : null}
          {note ? <p className="truncate text-xs text-muted-foreground">{note}</p> : null}
        </div>
        <div
          data-slot="tile-controls"
          className={cn(
            "-mr-1.5 flex shrink-0 items-center transition-opacity print:hidden",
            bare && "rounded-md bg-card",
            menuOpen || switchOpen
              ? "opacity-100"
              : "opacity-0 group-hover/tile:opacity-100 group-focus-within/tile:opacity-100 [@media(hover:none)]:opacity-100",
          )}
        >
          {rows?.length && canExport ? (
            <ExportMenu
              title={tile.title}
              rows={rows}
              labels={Object.fromEntries(
                Object.keys(rows[0] ?? {}).map((column) => [column, label(column)]),
              )}
              target={() => body.current}
              {...(download ? { download } : {})}
            />
          ) : null}
          {canEdit && choices.length > 1 && !broken ? (
            // Switches between the types the chart rules keep for its query, saved to the dashboard.
            <ChartTypeMenu
              views={choices}
              view={tile.chart.type}
              onChange={(type) => {
                if (type !== tile.chart.type)
                  onEdit({ op: "set_tile_chart", tileId: tile.id, type });
              }}
              label={(name) => `Chart: ${name}`}
              listLabel={`Show ${tile.title} as`}
              title="Chart type"
              disabled={busy}
              open={switchOpen}
              onOpenChange={setSwitchOpen}
            />
          ) : null}
          {canEdit ? (
            <TileMenu
              tile={tile}
              index={index}
              count={count}
              disabled={busy}
              open={menuOpen}
              onOpenChange={setMenuOpen}
              onRename={() => setRenaming(true)}
              onChange={
                fields ? (tab) => (onOpenEditor ? onOpenEditor(tab) : setChanging(tab)) : undefined
              }
              onEdit={onEdit}
              // A number compares one range with the one before: its dataset needs a date range.
              compares={
                takesCompare(tile) &&
                (!comparesTotal(tile) ||
                  Boolean(catalog?.find((entry) => entry.dataset === tile.dataset)?.dateFilter))
              }
            />
          ) : null}
        </div>
        {canEdit && fields && !onOpenEditor ? (
          <TileEditor
            open={changing !== null}
            onOpenChange={(open) => setChanging(open ? (changing ?? "data") : null)}
            fields={fields}
            catalog={catalog ?? []}
            defaults={defaults}
            initial={tile}
            initialTab={changing ?? "data"}
            {...(dashboardFilters ? { dashboardFilters } : {})}
            onSave={async (content) =>
              onEdit({ op: "update_tile", tileId: tile.id, tile: content })
            }
          />
        ) : null}
      </header>
      <div ref={body} className={cn("min-w-0 flex-1 bg-card px-3.5 pb-3", bare ? "pt-3" : "pt-2")}>
        {children}
      </div>
      {canEdit ? (
        <span
          aria-hidden
          title="Drag to resize"
          onPointerDown={resize.start}
          className="absolute right-0 bottom-0 size-4 cursor-nwse-resize touch-none opacity-0 transition-opacity group-hover/tile:opacity-100 print:hidden [@media(hover:none)]:hidden"
          style={{
            background:
              "linear-gradient(135deg, transparent 50%, var(--border-strong, currentColor) 50%, var(--border-strong, currentColor) 60%, transparent 60%, transparent 70%, var(--border-strong, currentColor) 70%, var(--border-strong, currentColor) 80%, transparent 80%)",
          }}
        />
      ) : null}
      {sized ? (
        // The new size from the tile's corner, drawn over the grid and any tile under it.
        <div
          aria-hidden
          data-slot="tile-resize-frame"
          // On the tile's outer edge: -1px past its own border, so the two lines meet.
          className="pointer-events-none absolute -top-px -left-px rounded-xl border border-dashed border-accent/60 bg-accent/5"
          style={{ width: sized.frame.width, height: sized.frame.height }}
        >
          <span className="absolute right-2 bottom-2 text-xs text-muted-foreground tabular-nums">
            {WIDTHS.find((option) => option.w === sized.w)?.name} · {sized.height}px
          </span>
        </div>
      ) : null}
    </section>
  );
}

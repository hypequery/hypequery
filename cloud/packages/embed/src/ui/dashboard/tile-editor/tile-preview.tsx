"use client";

import { useEffect, useMemo, useState } from "react";
import { AnswerSourceProvider, ChartSkeleton, type AnswerSource, type Row } from "../../index";
import { useDashboardSource } from "../source";
import { Button } from "../../button";
import { Segmented } from "./option-controls";
import { TileSqlView } from "./tile-sql-view";
import type { AnalysisTile, ChartDisplay } from "../lib/document";
import { chartWithModel } from "../lib/chart-labels";
import type { DashboardDatasetFields } from "../lib/field-catalog";
import { periodDays } from "../lib/date-range";
import {
  zoomsDateRange,
  type DashboardDatasetFilters,
  type DashboardFilters,
} from "../lib/tile-query";
import { TileData } from "../tile-body";
import { tileRunKey } from "../use-tile-result";
import { isEmptyQuery } from "./tile-draft";

/** How long the editor waits for the user to stop changing the tile before it queries. */
export const PREVIEW_DELAY_MS = 400;

/**
 * The tile as the grid will draw it, with the same query runner and chart,
 * once the draft has settled. An empty or broken draft never queries. While
 * a change settles and reruns, the last preview stays, dimmed, until the new
 * one replaces it: the preview never blanks between two edits.
 */
export function TilePreview({
  tile,
  source,
  blocked,
  view: dashboardView,
  filters,
  fields,
  defaults,
  onRows,
}: {
  tile: AnalysisTile;
  /** The rows the preview drew, e.g. to name its series. */
  onRows?: (rows: readonly Row[] | null) => void;
  /** Where its rows come from; the server's tile preview by default. */
  source?: AnswerSource | undefined;
  /** The dashboard's display defaults, so the preview reads like the grid. */
  defaults?: ChartDisplay | undefined;
  /** The model's labels and formats, so the preview reads like the grid. */
  fields?: readonly DashboardDatasetFields[];
  /** Why the draft can't run yet, e.g. a field Published lacks. */
  blocked: string | null;
  /** The dashboard's filters as the viewer sees them: the preview runs as the grid will. */
  view?: DashboardFilters | undefined;
  /** The dataset's filters: with a date filter, dragging across the preview zooms it. */
  filters?: DashboardDatasetFilters | undefined;
}) {
  const { answers, compileTile } = useDashboardSource();
  // The SQL the tile runs, for a host that lets the viewer see it and previews on its server.
  const offersSql = Boolean(compileTile) && !source;
  const [showing, setShowing] = useState<"chart" | "sql">("chart");
  const sql = offersSql && showing === "sql";
  // The days dragged across: a look at the preview, never saved with the tile.
  const [days, setDays] = useState<{ from: string; to: string } | null>(null);
  const zooms = !source && zoomsDateRange(filters, tile);
  const zoomed = zooms ? days : null;
  const view = useMemo(
    () => (zoomed ? { filters: [], ...dashboardView, dateRange: zoomed } : dashboardView),
    [zoomed, dashboardView],
  );
  const key = JSON.stringify(tile);
  const runnable = !blocked && !isEmptyQuery(tile.query);
  // The tile the preview runs: the draft once it stops changing, never an empty or broken one.
  const [settled, setSettled] = useState<{
    readonly key: string;
    readonly tile: AnalysisTile;
  } | null>(() => (runnable ? { key, tile } : null));
  useEffect(() => {
    if (!runnable) return;
    const timer = setTimeout(
      () => setSettled({ key, tile: JSON.parse(key) as AnalysisTile }),
      PREVIEW_DELAY_MS,
    );
    return () => clearTimeout(timer);
  }, [key, runnable]);
  // A change to what the tile counts reruns it once settled, the last preview dimmed till then;
  // a change to its title or look alone redraws the rows it has at once.
  const sameRun =
    settled !== null &&
    JSON.stringify(tileRunKey(settled.tile)) === JSON.stringify(tileRunKey(tile));
  const next = sameRun ? tile : settled?.tile;
  const pending = !sameRun;
  // The same tile while its content is: the editor builds a new one on every
  // render (a tab switch is one), and a new chart replays its animation, so
  // the data labels would blink out and back.
  const shownKey = next ? JSON.stringify(next) : "";
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const shown = useMemo(() => next, [shownKey]);
  const chart = useMemo(() => (shown ? chartWithModel(shown, fields) : null), [shown, fields]);
  const data = useMemo(
    () =>
      shown && chart ? (
        <AnswerSourceProvider source={source ?? answers}>
          <TileData
            tile={shown}
            chart={chart}
            eager
            pending={pending}
            // Without a source of its own, the server previews it as the grid will run it.
            {...(source
              ? { source: { query: shown.query } }
              : { run: { kind: "preview" as const, display: defaults, view } })}
            {...(zooms
              ? {
                  onZoom: (from, to, grain) => {
                    const range = periodDays(from, to, grain);
                    if (range) setDays(range);
                  },
                }
              : {})}
            {...(onRows ? { onRows } : {})}
          />
        </AnswerSourceProvider>
      ) : null,
    [shown, chart, pending, source, answers, defaults, onRows, view, zooms],
  );
  return (
    <section
      aria-label="Preview"
      className="flex min-h-[260px] min-w-0 flex-col overflow-hidden rounded-xl border border-border bg-card"
    >
      <header className="flex min-w-0 items-center justify-between gap-3 px-3.5 pt-3">
        {tile.hideTitle ? null : (
          <h3 className="truncate text-lg font-semibold text-foreground">{tile.title}</h3>
        )}
        <div className="ml-auto flex shrink-0 items-center gap-2">
          {zoomed ? (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="h-7"
              onClick={() => setDays(null)}
            >
              Reset zoom
            </Button>
          ) : null}
          {offersSql ? (
            <Segmented
              label="Preview"
              value={showing}
              options={[
                { value: "chart", label: "Chart" },
                { value: "sql", label: "SQL" },
              ]}
              onChange={(next) => setShowing(next ?? "chart")}
            />
          ) : null}
        </div>
      </header>
      {sql && !blocked && !isEmptyQuery(tile.query) ? (
        <div className="min-w-0 flex-1 px-3.5 pt-2 pb-3">
          <TileSqlView tile={settled?.tile ?? null} display={defaults} view={view} />
        </div>
      ) : null}
      {/* Kept mounted under SQL: its rows still name the Display tab's series. */}
      <div
        className={
          sql && !blocked && !isEmptyQuery(tile.query)
            ? "hidden"
            : "min-w-0 flex-1 px-3.5 pt-2 pb-3"
        }
      >
        {blocked ? (
          <p className="py-6 text-center text-base text-muted-foreground">{blocked}</p>
        ) : isEmptyQuery(tile.query) ? (
          <p className="py-6 text-center text-base text-muted-foreground">
            Pick a measure or a dimension to see the tile.
          </p>
        ) : data ? (
          data
        ) : (
          <ChartSkeleton type={tile.chart.type} />
        )}
      </div>
    </section>
  );
}

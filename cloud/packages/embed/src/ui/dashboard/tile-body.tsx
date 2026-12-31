"use client";

import { useEffect, useRef, useState } from "react";
import { RiErrorWarningLine as Warning, RiLockLine as Lock } from "@remixicon/react";
import {
  AnswerChart,
  CHART_HEIGHT,
  ChartSkeleton,
  QueryError,
  useAnswerData,
  useNearViewport,
  type ChartInteractions,
  type Row,
} from "../index";
import { CHART_KINDS, defaultPageSize } from "../../charts/kinds";
import { cn } from "../utils";
import { ResultFrame, useKeptResult } from "../result-frame";
import type { AnalysisTile, ChartSpec } from "./lib/document";
import type { BrokenTile } from "./lib/record";
import { useOptionalDashboardSource, type DashboardSource } from "./source";
import { useTileResult, type TileRun } from "./use-tile-result";

/** A chart's height in a tile: its own when dragged to one, else normal or tall (twice). */
export const tileHeight = (tile: Pick<AnalysisTile, "layout">) =>
  tile.layout?.height ?? (tile.layout?.h === 2 ? CHART_HEIGHT * 2 : CHART_HEIGHT);

/**
 * A tile's numbers: the server runs the tile as its chart type needs
 * (a table's page, the top categories and an exact "Other", a grain that
 * fits) and the SDK's answer chart draws what came back. It runs once near
 * the viewport, or at once when `eager` (presenting). With a `source`
 * instead, it runs the query as given, e.g. on a draft's staging release.
 * Nothing here reads a number from the document.
 */
export function TileData({
  tile,
  chart: own = tile.chart,
  run,
  source,
  eager = false,
  paused = false,
  pending = false,
  refreshedAt,
  onRows,
  onLoading,
  onZoom,
  runTile,
  ...interactions
}: {
  tile: AnalysisTile;
  /** The chart as drawn, e.g. with the data model's labels and formats. */
  chart?: ChartSpec;
  /** How the server runs it; ignored with a `source`. */
  run?: TileRun;
  /** Runs `query` through an answer source instead of the server's tile planner. */
  source?: { readonly query: AnalysisTile["query"] };
  /** Run without waiting for the viewport, e.g. presenting or printing. */
  eager?: boolean;
  /** Hold off, e.g. while an edit saves, so the server reads the tile as saved. */
  paused?: boolean;
  /** A change is on its way that will rerun it, e.g. an editor's draft settling: shown as loading. */
  pending?: boolean;
  refreshedAt?: number;
  /** Runs the tile outside a dashboard, e.g. an answer card's server table in chat. */
  runTile?: DashboardSource["runTile"];
  /** The rows drawn, e.g. for the tile's downloads. */
  onRows?: (rows: readonly Row[] | null) => void;
  /**
   * Whether it is running now, e.g. for a host's busy state: rows are null both
   * while loading and after a failed run, so they can't say which.
   */
  onLoading?: (loading: boolean) => void;
  /** Dragging across a time axis, with the grain the periods are in. */
  onZoom?: (from: string, to: string, grain: AnalysisTile["query"]["by"]) => void;
} & Omit<ChartInteractions, "onZoom" | "paging">) {
  const [element, setElement] = useState<HTMLDivElement | null>(null);
  // Only tiles on screen run: off-screen ones wait, showing their last result, until scrolled back.
  const near = useNearViewport(element, { live: true });
  const enabled = (eager || near) && !paused;
  const server = useTileResult({
    run: run ?? { kind: "preview" },
    tile,
    enabled: enabled && !source,
    ...(refreshedAt ? { refreshedAt } : {}),
    ...(runTile ? { runTile } : {}),
  });
  const direct = useAnswerData(
    { dataset: tile.dataset, query: source?.query ?? tile.query },
    { enabled: enabled && Boolean(source) },
  );
  const rows = source ? direct.rows : (server.result?.rows ?? null);
  const error = source ? direct.error : server.error;
  const loading = source ? direct.loading : server.loading;
  const retry = source ? direct.retry : server.retry;
  const requestId = source ? undefined : server.requestId;
  const host = useOptionalDashboardSource();
  const result = source ? null : server.result;
  const grain = result?.grain ?? (source?.query ?? tile.query).by;
  const height = tileHeight(tile);
  // While an edit, a filter, a page or a refresh reruns it, or after the rerun failed, the
  // last result stays, dimmed, with the chart it was drawn as: never a blank, never new
  // chart settings over old rows. The view may draw it otherwise, e.g. compared with the
  // previous period (AN-V2).
  const shown = useKeptResult(
    rows ? { rows, result, chart: result?.chart ?? own, grain } : null,
    (kept) => [kept.rows, kept.result, JSON.stringify(kept.chart), kept.grain],
  );
  const chart = shown?.chart ?? own;
  const report = useRef(onRows);
  useEffect(() => {
    report.current = onRows;
  });
  useEffect(() => {
    report.current?.(rows);
  }, [rows]);
  const reportLoading = useRef(onLoading);
  useEffect(() => {
    reportLoading.current = onLoading;
  });
  const running = loading || pending;
  useEffect(() => {
    reportLoading.current?.(running);
  }, [running]);
  const table = chart.type === "table" || chart.type === "pivot";
  const notes = shown?.result?.notes ?? [];
  return (
    <div ref={setElement}>
      {!shown ? (
        loading ? (
          <ChartSkeleton
            type={own.type}
            height={height}
            // A table's size is known before its rows: a page of them, its fields across.
            {...(table
              ? {
                  table: {
                    rows: chart.table?.pageSize ?? defaultPageSize(chart.type),
                    columns: Math.max(
                      1,
                      (tile.query.dimensions?.length ?? 0) +
                        (tile.query.measures?.length ?? 0) +
                        (tile.query.by ? 1 : 0),
                    ),
                  },
                }
              : {})}
          />
        ) : (
          <QueryError
            message={error}
            requestId={requestId}
            requestHref={requestId ? host?.requestHref?.(requestId) : undefined}
            onRetry={retry}
            {...(CHART_KINDS[own.type]?.family === "number" ? { compact: true } : { height })}
          />
        )
      ) : (
        <ResultFrame
          loading={loading || pending}
          error={
            error ? (
              <QueryError
                message={error}
                requestId={requestId}
                requestHref={requestId ? host?.requestHref?.(requestId) : undefined}
                onRetry={retry}
                compact
              />
            ) : null
          }
          // A table sized by hand holds to its height and scrolls inside it. A chart never
          // does: its own height is set, and its legend and notes add to the tile, so a chart
          // that scrolled would show scrollbars that come and go, resize it, and loop.
          style={tile.layout?.height && table ? { maxHeight: height + 48 } : undefined}
          className={cn(
            tile.layout?.height &&
              table &&
              "overflow-x-hidden overflow-y-auto [scrollbar-gutter:stable] [&_[data-slot=table-container]]:max-h-none",
          )}
        >
          <AnswerChart
            spec={chart}
            rows={shown.rows}
            title={tile.title}
            grain={shown.grain}
            height={height}
            compact
            {...interactions}
            {...(onZoom ? { onZoom: (from, to) => onZoom(from, to, shown.grain) } : {})}
            {...(table && !source && shown.result?.page
              ? {
                  paging: {
                    offset: shown.result.page.offset,
                    size: shown.result.page.limit,
                    hasMore: shown.result.page.hasMore,
                    sort: server.sort,
                    onPage: server.setOffset,
                    onSort: server.setSort,
                    totals: shown.result.totals,
                    pivotTotals: shown.result.pivotTotals,
                  },
                }
              : {})}
          />
          {notes.length ? (
            <p data-slot="tile-notes" className="mt-1.5 text-xs text-muted-foreground">
              {notes.join(" ")}
            </p>
          ) : null}
        </ResultFrame>
      )}
    </div>
  );
}

/**
 * A tile Published can no longer run for the viewer: named, never queried.
 * `published` names Published in the app; without it (the embed) it says only
 * that the data isn't available.
 */
export function BrokenTileNotice({
  tile,
  broken,
  published = false,
}: {
  tile: AnalysisTile;
  broken: BrokenTile;
  /** The app: the viewer knows Published, so the notice names it. Unset in the embed. */
  published?: boolean;
}) {
  if (broken.noAccess)
    return (
      <div role="note" className="flex gap-2 py-2 text-base text-muted-foreground">
        <Lock aria-hidden className="mt-px size-4 shrink-0" />
        <p>You don&apos;t have access to this data. Ask an Owner or Admin if you need it.</p>
      </div>
    );
  if (!published)
    return (
      <div role="note" className="flex gap-2 py-2 text-base text-muted-foreground">
        <Warning aria-hidden className="mt-px size-4 shrink-0 text-destructive" />
        <p>
          {broken.reason === "dataset-unavailable"
            ? "This tile's data isn't available any more."
            : `This tile uses fields that are no longer available: ${broken.missing.join(", ")}.`}
        </p>
      </div>
    );
  return (
    <div role="note" className="flex gap-2 py-2 text-base text-muted-foreground">
      <Warning aria-hidden className="mt-px size-4 shrink-0 text-destructive" />
      {broken.reason === "dataset-unavailable" ? (
        <p>
          <code className="font-mono text-foreground">{tile.dataset}</code> isn&apos;t available to
          members on Published, so this tile can&apos;t run.
        </p>
      ) : (
        <p>
          Published no longer has{" "}
          {broken.missing.map((field, index) => (
            <span key={field}>
              {index > 0 ? ", " : null}
              <code className="font-mono text-foreground">{field}</code>
            </span>
          ))}
          , so this tile can&apos;t run. Change the tile or remove it.
        </p>
      )}
    </div>
  );
}

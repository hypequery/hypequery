import type {
  AnalysisTile,
  DashboardSource,
  TileResult,
  TileRun,
  TileRunBody,
  TileSql,
} from "@hypequery/embed/internal/dashboard";
import type { AnswerSource } from "@hypequery/embed/internal/ui";
import { productionAnswers } from "@/components/assistant/answer-source";
import { downloadFile } from "@/lib/client/download-file";
import { requestLogHref } from "@/lib/request-logs/request-id";
import {
  duplicateDashboard,
  readDashboard,
  restoreDashboardVersion,
  saveDashboard,
  setDashboardShared,
} from "@/lib/dashboards/client";
import { errorOf } from "@/lib/semantic-draft/client/fetch";
import { viewBody } from "@hypequery/embed/internal/dashboard-lib/tile-query";

/** Runs one tile on the server as the member: a saved tile, or a draft as it stands. */
export async function fetchTile(
  run: TileRun,
  tile: AnalysisTile,
  body: TileRunBody,
  signal: AbortSignal,
): Promise<TileResult> {
  const url =
    run.kind === "saved"
      ? `/api/dashboards/${encodeURIComponent(run.dashboardId)}/tiles/${encodeURIComponent(tile.id)}/query`
      : "/api/dashboards/tiles/query";
  const response = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      ...body,
      ...(run.kind === "saved"
        ? { view: viewBody(run.view) }
        : {
            tile,
            ...(run.display ? { display: run.display } : {}),
            ...(run.view ? { view: viewBody(run.view) } : {}),
          }),
    }),
    signal,
  });
  if (!response.ok) {
    // Keep the failed request's id, so the tile can link to it in Logs.
    const body = (await response
      .clone()
      .json()
      .catch(() => null)) as { requestId?: unknown; busy?: unknown } | null;
    const requestId = typeof body?.requestId === "string" ? body.requestId : undefined;
    // No gateway slot was free for the whole wait: the tile asks again (`retryWhenBusy`).
    const busy = response.status === 429 && body?.busy === true;
    const wait = Number(response.headers.get("retry-after"));
    throw Object.assign(new Error(await errorOf(response, "The query could not run.")), {
      ...(requestId ? { requestId } : {}),
      ...(busy ? { busy: true, ...(wait > 0 ? { retryAfterSeconds: wait } : {}) } : {}),
    });
  }
  return (await response.json()) as TileResult;
}

/** The SQL the tile editor's draft runs, compiled by the executor (decision 0031). */
export async function fetchTileSql(
  tile: AnalysisTile,
  run: Extract<TileRun, { kind: "preview" }>,
  signal: AbortSignal,
): Promise<TileSql> {
  const response = await fetch("/api/dashboards/tiles/sql", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      tile,
      ...(run.display ? { display: run.display } : {}),
      ...(run.view ? { view: viewBody(run.view) } : {}),
    }),
    signal,
  });
  if (!response.ok) throw new Error(await errorOf(response, "The SQL could not be read."));
  return (await response.json()) as TileSql;
}

/**
 * The app's dashboards for the signed-in member, through the session routes
 * (`/api/dashboards`): tiles run on the server, plain queries (a filter's
 * values) on Published with the member's access, and downloads stream from
 * the server. `canEdit` is the member's role: they still edit only their own.
 * Editors also get the SQL a draft tile runs (`options.sql`).
 */
export function cloudDashboardSource(
  canEdit: boolean,
  options: {
    /** The member may see the SQL a tile runs (`query:view-sql`); the server checks again. */
    readonly sql?: boolean;
  } = {},
): DashboardSource {
  const answers: AnswerSource = {
    runQuery: (...args) => productionAnswers.runQuery(...args),
    queryNote: "Ran on Published with your access.",
  };
  return {
    requestHref: requestLogHref,
    runTile: fetchTile,
    ...(options.sql ? { compileTile: fetchTileSql } : {}),
    // AN-V3: a saved funnel or retention tile runs as the server reads it; an earlier version's as it stands.
    runEventTile: async (dashboardId, tile, signal) => {
      if (!dashboardId)
        return productionAnswers.runEventOperation!(tile.dataset, tile.operation, signal);
      const url = `/api/dashboards/${encodeURIComponent(dashboardId)}/event-tiles/${encodeURIComponent(tile.id)}/query`;
      const response = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
        signal,
      });
      const requestId = response.headers.get("x-hypequery-request-id") ?? undefined;
      if (!response.ok)
        throw Object.assign(new Error(await errorOf(response, "The analysis could not run.")), {
          ...(requestId ? { requestId } : {}),
        });
      const { rows } = (await response.json()) as { rows: Record<string, unknown>[] };
      return { rows, ...(requestId ? { requestId } : {}) };
    },
    answers,
    read: (id) => readDashboard(id),
    save: (id, document, expectedRevision) => saveDashboard(id, document, expectedRevision),
    restore: (id, revision, expectedRevision) =>
      restoreDashboardVersion(id, revision, expectedRevision),
    setShared: (id, shared) => setDashboardShared(id, shared),
    duplicate: (id) => duplicateDashboard(id),
    download: (dashboardId, tile, view, format) =>
      downloadFile(
        `/api/dashboards/${encodeURIComponent(dashboardId)}/tiles/${encodeURIComponent(tile.id)}/export`,
        { format, view },
        `${tile.title}.${format}`,
      ),
    canEdit,
    canExport: true,
  };
}

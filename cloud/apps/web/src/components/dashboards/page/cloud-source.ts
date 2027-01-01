import type {
  AnalysisTile,
  DashboardResult,
  DashboardSource,
  TileResult,
  TileRun,
  TileRunBody,
  TileSql,
} from "@hypequery/embed/internal/dashboard";
import type { AnswerSource } from "@hypequery/embed/internal/ui";
import { productionAnswers } from "@/components/assistant/answer-source";
import { readAnswer } from "@/lib/dashboards/answer-request";
import { downloadFile } from "@/lib/dashboards/download-result";
import { requestLogHref } from "@/lib/request-logs/request-id";
import {
  duplicateDashboard,
  listDashboardVersions,
  readDashboard,
  readDashboardVersion,
  restoreDashboardVersion,
  saveDashboard,
} from "@/lib/dashboards/client";
import { shareDashboard } from "../share-dashboard";
import { draftFetch, draftJson } from "@/lib/semantic-draft/client/fetch";
import { viewBody } from "@hypequery/embed/internal/dashboard-lib/tile-query";

/** What a read gave, or its refusal thrown: version history shows it with a retry. */
async function valueOf<T>(read: Promise<DashboardResult<T>>): Promise<T> {
  const result = await read;
  if (!result.ok) throw new Error(result.message);
  return result.value;
}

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
  const response = await draftFetch(null, url, {
    method: "POST",
    json: {
      ...body,
      ...(run.kind === "saved"
        ? { view: viewBody(run.view) }
        : {
            tile,
            ...(run.display ? { display: run.display } : {}),
            ...(run.view ? { view: viewBody(run.view) } : {}),
          }),
    },
    signal,
  });
  return (await readAnswer<TileResult>(response, "The query could not run.")).body;
}

/** The SQL the tile editor's draft runs, compiled by the executor (decision 0031). */
export async function fetchTileSql(
  tile: AnalysisTile,
  run: Extract<TileRun, { kind: "preview" }>,
  signal: AbortSignal,
): Promise<TileSql> {
  return draftJson<TileSql>("/api/dashboards/tiles/sql", {
    json: {
      tile,
      ...(run.display ? { display: run.display } : {}),
      ...(run.view ? { view: viewBody(run.view) } : {}),
    },
    signal,
    fallback: "The SQL could not be read.",
  });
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
      const response = await draftFetch(null, url, { method: "POST", json: {}, signal });
      const {
        body: { rows },
        requestId,
      } = await readAnswer<{ rows: Record<string, unknown>[] }>(
        response,
        "The analysis could not run.",
      );
      return { rows, ...(requestId ? { requestId } : {}) };
    },
    answers,
    read: (id) => readDashboard(id),
    save: (id, document, expectedRevision) => saveDashboard(id, document, expectedRevision),
    restore: (id, revision, expectedRevision) =>
      restoreDashboardVersion(id, revision, expectedRevision),
    versions: {
      list: (id) => valueOf(listDashboardVersions(id)),
      read: (id, revision) => valueOf(readDashboardVersion(id, revision)),
    },
    setShared: (id, shared) => shareDashboard(id, shared),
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

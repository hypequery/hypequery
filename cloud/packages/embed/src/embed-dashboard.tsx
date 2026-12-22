import { useEffect, useMemo, useRef, useState } from "react";
import type { EmbedClient } from "./client";
import { useEmbed, useEmbedCatalog } from "./context";
import { useEmbedDashboard } from "./hooks";
import {
  EmbedRequestError,
  type Dashboard as StoredDashboard,
  type CatalogDataset,
  type HostEvent,
  type QueryFilter,
} from "./protocol";
import { useAnswerSource } from "./ui/answer-source";
import { ErrorNotice } from "./ui/error-notice";
import { DashboardView } from "./ui/dashboard/dashboard-view";
import type { DashboardRecord, DashboardResult } from "./ui/dashboard/lib/record";
import type { DashboardSource } from "./ui/dashboard/source";
import { viewBody } from "./ui/dashboard/lib/tile-query";
import { describeFilter } from "./ui/describe-query";
import { fieldLabel, pageFiltersFor } from "./ui/query-edit";
import { Skeleton } from "./ui/skeleton";
import { cn } from "./ui/utils";

export interface DashboardProps {
  readonly id: string;
  /** A link to this dashboard in the host's product; the owner can copy it after sharing. */
  readonly shareUrl?: (dashboardId: string) => string;
  /** A viewer duplicated it to edit: open the copy (e.g. update the host's URL). */
  readonly onDuplicate?: (dashboardId: string) => void;
  /**
   * Off to show the owner's dashboard read-only too, e.g. on a host's
   * dashboard page. Viewers never edit, whatever this says.
   */
  readonly editable?: boolean;
  /** Change it to reload, e.g. when the assistant updated this dashboard. */
  readonly refresh?: number;
  /** The dashboard loaded or changed: its title, and whether this person owns it. */
  readonly onLoad?: (dashboard: StoredDashboard) => void;
  readonly className?: string;
}

/** A stored embedded dashboard as the shared renderer shows it. */
function recordOf(dashboard: StoredDashboard): DashboardRecord {
  return {
    id: dashboard.id,
    title: dashboard.title,
    document: dashboard.document,
    revision: dashboard.revision,
    mine: dashboard.access !== "viewer",
    shared: Boolean(dashboard.sharedAt),
    sharedAt: dashboard.sharedAt ?? null,
    brokenTiles: dashboard.brokenTiles,
    brokenFilters: dashboard.brokenFilters,
  };
}

/** A request's outcome as the renderer takes it: the value, or the refusal's status and message. */
async function outcome<T>(
  run: () => Promise<T>,
  /** On a stale save (409): the dashboard as it is now, for Reload. */
  current?: () => Promise<DashboardRecord>,
): Promise<DashboardResult<T>> {
  try {
    return { ok: true, value: await run() };
  } catch (cause) {
    const status = cause instanceof EmbedRequestError ? cause.status : 0;
    const message = cause instanceof Error ? cause.message : "Something went wrong.";
    if (status === 409 && current) {
      const now = await current().catch(() => undefined);
      return { ok: false, status, message, ...(now ? { current: now } : {}) };
    }
    return { ok: false, status, message };
  }
}

/**
 * Calls a host page's callback after the request it reports has succeeded:
 * a callback that throws is the host's bug, not a failed save.
 */
function hostCallback(callback: () => void) {
  try {
    callback();
  } catch (error) {
    console.error(error);
  }
}

/**
 * The end user's dashboards as a dashboard source: tiles run on the
 * server through the end user's token, narrowed by the page's filters; saves,
 * versions, sharing within the tenant and Duplicate use the dashboard API.
 * Downloads hold the rows a tile shows, where the permission set allows them.
 */
export function embedDashboardSource({
  client,
  onEvent,
  answers,
  pageFilters,
  allowExport,
  onSaved,
}: {
  client: EmbedClient;
  onEvent: (event: HostEvent) => void;
  answers: DashboardSource["answers"];
  pageFilters: readonly QueryFilter[];
  allowExport: boolean;
  onSaved?: (dashboard: StoredDashboard) => void;
}): DashboardSource {
  const current = (id: string) => async () => recordOf(await client.getDashboard(id));
  return {
    runTile: (run, tile, body, signal) => {
      const request = {
        ...body,
        ...(run.view ? { view: viewBody(run.view) } : {}),
        ...(pageFilters.length ? { pageFilters } : {}),
      };
      return run.kind === "saved"
        ? client.runDashboardTile(run.dashboardId, tile.id, request, signal)
        : client.runDraftTile(tile, request, signal, run.display);
    },
    answers,
    read: (id) => outcome(current(id)),
    save: async (id, document, expectedRevision) => {
      const result = await outcome(
        () => client.saveDashboard(id, document, expectedRevision),
        current(id),
      );
      if (!result.ok) return result;
      const saved = result.value;
      hostCallback(() =>
        onEvent({ type: "dashboardSaved", dashboardId: saved.id, revision: saved.revision }),
      );
      hostCallback(() => onSaved?.(saved));
      return { ok: true, value: recordOf(saved) };
    },
    versions: {
      list: (id) => client.listDashboardVersions(id),
      read: async (id, revision) => (await client.getDashboardVersion(id, revision)).document,
    },
    setShared: (id, shared) =>
      outcome(async () => {
        const now = await client.shareDashboard(id, shared);
        return { mine: true, shared: now, sharedAt: now ? new Date().toISOString() : null };
      }),
    duplicate: async (id) => {
      const result = await outcome(() => client.duplicateDashboard(id));
      if (!result.ok) return result;
      const copy = result.value;
      hostCallback(() =>
        onEvent({ type: "dashboardSaved", dashboardId: copy.id, revision: copy.revision }),
      );
      return { ok: true, value: { id: copy.id } };
    },
    canEdit: true,
    canExport: allowExport,
  };
}

/**
 * One embedded dashboard on its own (decision 0015 §7), drawn by the same
 * renderer the app's project dashboards use: every tile runs on the
 * server as the end user near the viewport, with the dashboard's filters, date
 * range and the page's filters, and each tile's own; tables page, sort and
 * total in the query, pivots and an exact "Other" included. Tiles a later
 * publish broke say what they lack.
 *
 * Its owner edits it directly: rename it, filter it, add, edit,
 * resize, reorder or remove tiles, set chart defaults. Each change saves a
 * version guarded by revision, so a change over someone else's (another tab,
 * or the assistant) is refused, with Reload, rather than lost. Version
 * history previews earlier versions and restores one as a new version.
 * Anyone else sees it read-only and can duplicate it to edit.
 */
export function Dashboard({
  id,
  shareUrl,
  onDuplicate,
  editable = true,
  refresh = 0,
  onLoad,
  className,
}: DashboardProps) {
  const { client, onEvent, pageFilters } = useEmbed();
  const view = useEmbedDashboard(id, refresh);
  const loaded = view.dashboard;
  const latestOnLoad = useRef(onLoad);
  useEffect(() => {
    latestOnLoad.current = onLoad;
  });
  useEffect(() => {
    if (loaded) latestOnLoad.current?.(loaded);
  }, [loaded]);
  const { catalog, loading: catalogLoading } = useEmbedCatalog();
  const answers = useAnswerSource();
  const allowExport = catalog?.permissions.allowExport ?? false;
  // Who hears of saves: the host's current onLoad. A set, not the callback, so the
  // source (and its tiles' results) lasts across renders.
  const [saveListeners] = useState(() => new Set<(dashboard: StoredDashboard) => void>());
  useEffect(() => {
    if (!onLoad) return;
    saveListeners.add(onLoad);
    return () => {
      saveListeners.delete(onLoad);
    };
  }, [saveListeners, onLoad]);
  const source = useMemo(
    () =>
      embedDashboardSource({
        client,
        onEvent,
        answers,
        pageFilters,
        allowExport,
        onSaved: (saved) => saveListeners.forEach((listener) => listener(saved)),
      }),
    [client, onEvent, answers, pageFilters, allowExport, saveListeners],
  );
  const datasets = useMemo(
    () => new Map(catalog?.datasets.map((dataset) => [dataset.name, dataset])),
    [catalog],
  );

  if (view.status === "loading" || (catalogLoading && view.dashboard))
    return (
      <div
        role="status"
        aria-label="Loading the dashboard"
        className={cn("@container space-y-3 p-4", className)}
      >
        <Skeleton className="h-5 w-48" />
        <div className="grid gap-3 @min-[720px]:grid-cols-2">
          <Skeleton className="h-48" />
          <Skeleton className="h-48" />
        </div>
      </div>
    );
  if (!view.dashboard)
    return view.status === "error" ? (
      <div className={cn("p-6", className)}>
        <ErrorNotice message={view.error ?? "The dashboard couldn't load."} onRetry={view.reload} />
      </div>
    ) : (
      <div role="alert" className={cn("p-6 text-base", className)}>
        <p className="font-medium">
          {view.status === "no-access"
            ? "You don't have access to this dashboard"
            : "This dashboard isn't available"}
        </p>
        <p className="pt-1 text-base text-muted-foreground">
          {view.status === "no-access"
            ? "It uses data your account can't see. Ask its owner for a version without it."
            : "It may have been deleted, or it isn't shared with you."}
        </p>
      </div>
    );

  const { dashboard } = view;
  const locked = (name: string): readonly string[] => {
    const dataset: CatalogDataset | undefined = datasets.get(name);
    return pageFiltersFor(dataset, pageFilters).map((filter) =>
      describeFilter(filter, (field) => fieldLabel(dataset, field)),
    );
  };
  return (
    <article
      aria-label={`Dashboard: ${dashboard.title}`}
      data-slot="dashboard"
      className={cn("flex min-h-0 flex-col", className)}
    >
      <DashboardView
        // Reloaded after the assistant (or a pin) changed it: start from what it saved.
        key={`${dashboard.id}:${dashboard.revision}`}
        initial={recordOf(dashboard)}
        source={source}
        catalog={catalog?.dashboard?.filters ?? []}
        fields={catalog?.dashboard?.fields ?? []}
        noun="dashboard"
        // An embed's viewers are the customer's own users: they share with
        // their team, as the library beside this says, and have no project.
        audience="end-users"
        editable={editable}
        shareLink={shareUrl ? shareUrl(dashboard.id) : null}
        {...(onDuplicate ? { onDuplicated: onDuplicate } : {})}
        {...(pageFilters.length ? { lockedFilters: locked } : {})}
        // The host's page isn't the dashboard's own: no page shortcuts or print-all shortcut.
        print={false}
        shortcuts={false}
      />
    </article>
  );
}

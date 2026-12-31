import type {
  DashboardPerson,
  DashboardRecord,
  DashboardResult as SharedResult,
} from "@hypequery/embed/internal/dashboard-lib/record";
import type { AnalysisDocument } from "@/lib/analyses/document";
import type { DashboardTag } from "./tags";
import type { DashboardTheme, DashboardThemeInput } from "./theme";
import type { DashboardView } from "./view";

/**
 * The browser side of `/api/dashboards`: JSON shapes as the
 * handler sends them, and small fetch helpers every dashboard surface uses.
 */

export type { DashboardPerson };
/** A route's answer; `current` is the dashboard as saved when a save was refused as stale (409). */
export type DashboardResult<T, Current = DashboardJson> = SharedResult<T, Current>;
export {
  blankDashboard,
  newTileId,
  withTile,
} from "@hypequery/embed/internal/dashboard-lib/record";

/**
 * Who may change a dashboard (decision 0022 §5): its owner (`createdBy`)
 * alone. Shared ones are read-only to everyone else in the project.
 */
type DashboardAccessJson = {
  /** The signed-in member owns it. */
  readonly mine: boolean;
  /** Shared with the project, read-only; otherwise private to its owner. */
  readonly shared: boolean;
  readonly sharedAt: string | null;
  readonly tags: readonly DashboardTag[];
};

export type DashboardSummaryJson = DashboardAccessJson & {
  readonly id: string;
  readonly title: string;
  readonly revision: number;
  /** Each tile's chart type, in order, for the landing card's preview. */
  readonly tileTypes: readonly string[];
  /** Tiles that can't run on Published, for the landing card's badge. */
  readonly brokenTileCount?: number;
  readonly createdBy: DashboardPerson;
  readonly updatedBy: DashboardPerson;
  readonly createdAt: string;
  readonly updatedAt: string;
};

export type DashboardJson = DashboardRecord &
  DashboardAccessJson & {
    readonly createdBy: DashboardPerson;
    readonly updatedBy: DashboardPerson;
    readonly createdAt: string;
    readonly updatedAt: string;
    /** The owner's chat for it, which "Edit with chat" reopens; null for anyone else. */
    readonly homeThreadId?: string | null;
  };

export type DashboardVersionJson = {
  readonly revision: number;
  readonly author: "user" | "assistant";
  readonly user: DashboardPerson;
  readonly createdAt: string;
};

async function call<T, Current = DashboardJson>(
  path: string,
  pick: (body: Record<string, unknown>) => T,
  init?: RequestInit,
): Promise<DashboardResult<T, Current>> {
  let response: Response;
  try {
    response = await fetch(`/api/dashboards${path}`, {
      cache: "no-store",
      ...init,
      headers: init?.body ? { "content-type": "application/json" } : undefined,
    });
  } catch {
    return { ok: false, status: 0, message: "Couldn't reach hypequery. Check your connection." };
  }
  if (response.status === 204) return { ok: true, value: undefined as T };
  const body = (await response.json().catch(() => ({}))) as Record<string, unknown>;
  if (!response.ok)
    return {
      ok: false,
      status: response.status,
      message: typeof body.error === "string" ? body.error : "Something went wrong.",
      ...(body.dashboard || body.theme
        ? { current: (body.dashboard ?? body.theme) as Current }
        : {}),
    };
  return { ok: true, value: pick(body) };
}

export const listDashboards = () => call("", (body) => body.dashboards as DashboardSummaryJson[]);

export const readDashboard = (id: string) =>
  call(`/${encodeURIComponent(id)}`, (body) => body.dashboard as DashboardJson);

/** Everything a dashboard renders with, for the chat's side pane. */
export const readDashboardView = (id: string) =>
  call(`/${encodeURIComponent(id)}/view`, (body) => body.view as DashboardView);

/** What the tile editor can pick for this member, outside any dashboard. */
export const readDashboardFields = () =>
  call("/fields", (body) => ({
    fields: body.fields as DashboardView["fields"],
    catalog: body.catalog as DashboardView["catalog"],
  }));

export const createDashboard = (
  document: AnalysisDocument,
  author: "user" | "assistant" = "user",
) =>
  call("", (body) => body.dashboard as DashboardJson, {
    method: "POST",
    body: JSON.stringify({ document, author }),
  });

export const saveDashboard = (
  id: string,
  document: AnalysisDocument,
  expectedRevision: number,
  author: "user" | "assistant" = "user",
) =>
  call(`/${encodeURIComponent(id)}`, (body) => body.dashboard as DashboardJson, {
    method: "PUT",
    body: JSON.stringify({ document, expectedRevision, author }),
  });

export const deleteDashboard = (id: string) =>
  call<void>(`/${encodeURIComponent(id)}`, () => undefined, { method: "DELETE" });

/** Shares the member's own dashboard with the project, read-only, or stops sharing it. */
export const setDashboardShared = (id: string, shared: boolean) =>
  call(`/${encodeURIComponent(id)}/share`, (body) => body.dashboard as DashboardJson, {
    method: shared ? "POST" : "DELETE",
  });

/** A private, editable copy of a dashboard the member can open. */
export const duplicateDashboard = (id: string) =>
  call(`/${encodeURIComponent(id)}/duplicate`, (body) => body.dashboard as DashboardJson, {
    method: "POST",
  });

/** Puts a tag on a dashboard, or takes it off. */
export const setDashboardTag = (id: string, tagId: string, on: boolean) =>
  call(
    `/${encodeURIComponent(id)}/tags${on ? "" : `/${encodeURIComponent(tagId)}`}`,
    (body) => body.dashboard as DashboardJson,
    on ? { method: "POST", body: JSON.stringify({ tagId }) } : { method: "DELETE" },
  );

export const listDashboardVersions = (id: string) =>
  call(`/${encodeURIComponent(id)}/versions`, (body) => body.versions as DashboardVersionJson[]);

export const restoreDashboardVersion = (id: string, revision: number, expectedRevision: number) =>
  call(`/${encodeURIComponent(id)}/restore`, (body) => body.dashboard as DashboardJson, {
    method: "POST",
    body: JSON.stringify({ revision, expectedRevision }),
  });

/** The project's dashboard theme; revision 0 means never saved. */
export const readDashboardTheme = () =>
  call<DashboardTheme, DashboardTheme>("/theme", (body) => body.theme as DashboardTheme);

export const saveDashboardTheme = (theme: DashboardThemeInput, expectedRevision: number) =>
  call<DashboardTheme, DashboardTheme>("/theme", (body) => body.theme as DashboardTheme, {
    method: "PUT",
    body: JSON.stringify({ theme, expectedRevision }),
  });

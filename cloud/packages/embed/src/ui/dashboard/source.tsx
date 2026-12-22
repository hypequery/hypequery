"use client";

import { createContext, useContext, useState, type ReactNode } from "react";
import { SourceQueryStore } from "../query-store";
import type { AnswerRows, AnswerSource } from "../answer-source";
import type { Row } from "../../protocol";
import type { EventTile } from "./lib/event-tile";
import type { AnalysisDocument, AnalysisTile, ChartDisplay } from "./lib/document";
import type { DashboardRecord, DashboardResult, DashboardVersion } from "./lib/record";
import type { TileResult } from "./lib/tile-result";
import type { DashboardFilters } from "./lib/tile-query";

/**
 * Where a tile's numbers come from on the server: a saved tile on its
 * dashboard, read by the server and seen through the viewer's view, or a tile
 * not saved as it stands (the tile editor's draft, or an earlier version).
 */
export type TileRun =
  | {
      readonly kind: "saved";
      readonly dashboardId: string;
      readonly view: DashboardFilters;
    }
  | {
      readonly kind: "preview";
      readonly display?: ChartDisplay | undefined;
      /** The view it's seen through; none for the tile editor's preview. */
      readonly view?: DashboardFilters | undefined;
    };

/** What the viewer asks of a tile beyond its query: a table's page and sort, and fresh numbers. */
export type TileRunBody = {
  readonly page?: { readonly offset: number; readonly limit: number };
  readonly sort?: { readonly field: string; readonly direction: "asc" | "desc" };
  /** When the viewer last asked for fresh numbers: results cached before it run again. */
  readonly refreshedAt?: number;
};

/** One statement a tile runs on the database, laid out to read, and its positional parameters. */
export type TileSqlStatement = {
  readonly sql: string;
  readonly parameters: readonly unknown[];
  /** Run before it, in order, e.g. a time axis guard. */
  readonly preflight: readonly { readonly sql: string; readonly parameters: readonly unknown[] }[];
};

/** The SQL a tile runs: every statement, in order, and the tile's own failure if it has one. */
export type TileSql = {
  readonly statements: readonly TileSqlStatement[];
  readonly error?: string;
};

/**
 * Everything the dashboard renderer reads and writes, for one host: the app's
 * session routes for a member (`/api/dashboards`), or the embed API with an
 * end user's token. The renderer never calls `fetch` or knows a URL; what a
 * host can't do it leaves out, and the renderer hides that action.
 */
export interface DashboardSource {
  /** Runs one tile on the server, shaped by its chart type (a table's page, an exact "Other"). */
  readonly runTile: (
    run: TileRun,
    tile: AnalysisTile,
    body: TileRunBody,
    signal: AbortSignal,
  ) => Promise<TileResult>;
  /**
   * Runs plain dataset queries as the viewer: a filter's values, and answer
   * cards drawn in the grid.
   */
  readonly answers: AnswerSource;
  /** Reads the dashboard again, with what the published model can't run now. */
  readonly read: (id: string) => Promise<DashboardResult<DashboardRecord>>;
  /** Saves a document over `expectedRevision`; refused (409, with `current`) when someone saved since. */
  readonly save: (
    id: string,
    document: AnalysisDocument,
    expectedRevision: number,
  ) => Promise<DashboardResult<DashboardRecord>>;
  /** Brings back an earlier version as a new one. */
  readonly restore?: (
    id: string,
    revision: number,
    expectedRevision: number,
  ) => Promise<DashboardResult<DashboardRecord>>;
  /** The saved versions, newest first, and one version's document, for version history. */
  readonly versions?: {
    readonly list: (id: string) => Promise<readonly DashboardVersion[]>;
    readonly read: (id: string, revision: number) => Promise<AnalysisDocument>;
  };
  /** Shares the viewer's own dashboard, read-only, or stops sharing it. */
  readonly setShared?: (
    id: string,
    shared: boolean,
  ) => Promise<DashboardResult<Pick<DashboardRecord, "mine" | "shared" | "sharedAt">>>;
  /** A private, editable copy for the viewer; resolves its id. */
  readonly duplicate?: (id: string) => Promise<DashboardResult<{ readonly id: string }>>;
  /** A tile's whole result as a file, built by the server; without it, downloads hold the rows shown. */
  readonly download?: (
    dashboardId: string,
    tile: AnalysisTile,
    view: DashboardFilters,
    format: "csv" | "xlsx",
  ) => Promise<void>;
  /**
   * AN-V3: runs a funnel or retention tile as the viewer: the saved tile on its
   * dashboard (`dashboardId`), or the tile as it stands when there is none (an
   * earlier version). Without it, those tiles say they can't run here.
   */
  readonly runEventTile?: (
    dashboardId: string | null,
    tile: EventTile,
    signal: AbortSignal,
  ) => Promise<readonly Row[] | AnswerRows>;
  /**
   * Where the viewer can read a failed request, e.g. the app's Logs. The
   * embed leaves it out: an end user has no Logs.
   */
  readonly requestHref?: (requestId: string) => string;
  /**
   * The SQL the tile editor's draft runs, as the preview runs it. Only
   * for viewers who may see SQL (the app's editors); without it the editor
   * offers no SQL view. An embed never has it.
   */
  readonly compileTile?: (
    tile: AnalysisTile,
    run: Extract<TileRun, { kind: "preview" }>,
    signal: AbortSignal,
  ) => Promise<TileSql>;
  /** The viewer makes and changes their own dashboards; they still edit only their own. */
  readonly canEdit: boolean;
  /** Downloads are allowed, e.g. by the embed's permission set. */
  readonly canExport: boolean;
}

const DashboardSourceContext = createContext<DashboardSource | null>(null);

export function DashboardSourceProvider({
  source,
  children,
}: {
  source: DashboardSource;
  children: ReactNode;
}) {
  // A dashboard inside another that runs tiles differently keeps its results apart.
  const around = useContext(DashboardSourceContext);
  return (
    <DashboardSourceContext.Provider value={source}>
      <SourceQueryStore separate={around !== null && around.runTile !== source.runTile}>
        {children}
      </SourceQueryStore>
    </DashboardSourceContext.Provider>
  );
}

/** The nearest provider's source, or null outside a dashboard (e.g. an answer card in chat). */
export function useOptionalDashboardSource(): DashboardSource | null {
  return useContext(DashboardSourceContext);
}

/** The source the nearest provider gives. */
export function useDashboardSource(): DashboardSource {
  const source = useContext(DashboardSourceContext);
  if (!source) throw new Error("Dashboards must be used inside <DashboardSourceProvider>.");
  return source;
}

/**
 * Where the viewer's own view lives (filters, date range, present mode),
 * as a query string: the page's URL in the app, so a copied link opens the same
 * view; memory in the embed, which doesn't own the host's URL.
 */
export type DashboardLocation = {
  readonly search: string;
  readonly replace: (search: string) => void;
  /** A link to this page with `search`, e.g. for "Copy view-only link"; none where there's no page. */
  readonly href?: (search: string) => string;
};

/** A location held in memory: the view is the viewer's until the dashboard is closed. */
export function useMemoryLocation(): DashboardLocation {
  const [search, setSearch] = useState("");
  return { search, replace: setSearch };
}

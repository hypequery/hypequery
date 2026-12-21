"use client";
import type { DashboardSource } from "./dashboard/source";
import { createContext, useContext, type ComponentType, type ReactNode } from "react";
import type { TimeGrain } from "../format";
import type {
  Answer,
  CatalogDataset,
  ChartSpec,
  DatasetQuery,
  QueryFilter,
  Row,
} from "../protocol";
import {
  createQueryQueue,
  createRecentCache,
  useQueuedQuery,
  type QueryQueue,
  type RecentCache,
} from "./use-queued-query";
import {
  applyQueryTransforms,
  transformedFromFirstRows,
  transformExecutionQuery,
} from "./dashboard/lib/transforms";
import type { EventOperation } from "./dashboard/lib/event-tile";
import type { AnswerReadings } from "./answer-reading";
import type { PinnedDashboard } from "./dashboard/library/add-to-dashboard";
import type { CardActionResult } from "./dashboard/library/use-card-actions";

/** Draws an answer's rows, e.g. with a host's own chart library. */
export type ChartRenderer = ComponentType<{
  readonly spec: ChartSpec;
  readonly rows: readonly Row[];
  readonly title: string;
  /** The query's time grain, for period labels. */
  readonly grain?: TimeGrain | undefined;
}>;

/**
 * What a card's query returned: its rows and, when the source knows it, the
 * the app's request that served them (its `X-Hypequery-Request-Id`), so support
 * can find exactly what the card shows.
 */
export type AnswerRows = {
  readonly rows: readonly Row[];
  readonly requestId?: string;
  /** Where these rows sit in the whole result: when `hasMore`, they are only the first page. */
  readonly page?: { readonly limit: number; readonly offset: number; readonly hasMore: boolean };
  /**
   * Set when the query's compare or topN transforms ran over a result that hit
   * its row cap: how many rows they were calculated from.
   */
  readonly transformedFrom?: number;
};

/**
 * A query error that names the app request it came from, e.g. a refusal
 * with an `X-Hypequery-Request-Id`. The card shows the ID beside the message.
 */
export type AnswerQueryError = Error & {
  readonly requestId?: string;
  /** The gateway's code, e.g. `HQ_EXEC_QUERY_TIME_LIMIT`: the card's title names the limit. */
  readonly code?: string;
  /** Set when a second try can pass, e.g. a time or memory limit on a busy ClickHouse. */
  readonly retryable?: boolean;
};

/**
 * Where answer cards get their rows: the app's query route with the member's
 * session, or the embed API with an end user's token. Every number a card
 * shows comes from these rows, never from the assistant's reply. A source
 * may return the rows alone, or with the request that served them.
 */
/** How a card adds its answer to a dashboard; the card draws the picker. */
export type AddAnswerToDashboard = {
  /** The person's own dashboards (shared ones are read-only to them). */
  readonly listDashboards: () => Promise<
    CardActionResult<readonly { readonly id: string; readonly title: string }[]>
  >;
  readonly pin: (dashboardId: string, answer: Answer) => Promise<CardActionResult<PinnedDashboard>>;
  readonly pinNew: (answer: Answer) => Promise<CardActionResult<PinnedDashboard>>;
  /** Opens the dashboard beside the chat at this revision. */
  readonly onOpen?: (dashboardId: string, revision: number) => void;
};

export type AnswerSource = {
  readonly runQuery: (
    dataset: string,
    query: DatasetQuery,
    signal: AbortSignal,
  ) => Promise<readonly Row[] | AnswerRows>;
  /** A last line under "How it's calculated", e.g. whose access the query ran with. */
  readonly queryNote?: string;
  /**
   * How a dataset reads its rows, shown with the answer's details, e.g. a
   * dataset that reads only the current version of each record. None by default.
   */
  readonly datasetNotes?: Readonly<Record<string, string>>;
  /** Off when how answers are computed is hidden, e.g. by a permission set. */
  readonly showQuery?: boolean;
  /** Draws charts instead of the built-in renderer. */
  readonly Chart?: ChartRenderer;
  /**
   * AN-V3: runs a funnel or retention answer's operation on the dataset's
   * events route. Without it, those cards say they can't run here.
   */
  readonly runEventOperation?: (
    dataset: string,
    operation: EventOperation,
    signal: AbortSignal,
  ) => Promise<readonly Row[] | AnswerRows>;
  /**
   * Runs a table on the server as a dashboard tile does: one page,
   * sorted and totalled in the query. With it, a card's table view pages
   * and sorts on the server; without it, the card's own rows page in the browser.
   */
  readonly runTile?: DashboardSource["runTile"];
  /**
   * Downloads an answer's whole result, e.g. streamed by the host's server.
   *Without it, downloads hold the rows the card has.
   */
  readonly download?: (
    answer: Pick<Answer, "title" | "dataset" | "query" | "chart">,
    format: "csv" | "xlsx",
  ) => Promise<void>;
  /**
   * The fields a dataset offers this person. With it, cards get inline
   * controls that re-run the edited query here, without the model.
   */
  readonly datasetOf?: (dataset: string) => CatalogDataset | undefined;
  /**
   * Off when downloads aren't allowed, e.g. by the embed's permission set.
   * Absent means allowed (the app's own chat).
   */
  readonly allowExport?: boolean;
  /**
   * "Add to dashboard": the person's own dashboards to add the answer
   * to, as shown and without the page's filters, or a new one titled after
   * it. With `onOpen` the dashboard then opens beside the chat.
   */
  readonly addToDashboard?: AddAnswerToDashboard;
  /** Filters the person can't remove from a card, e.g. the page's context. */
  readonly lockedFilters?: readonly string[];
  /**
   * The host page's filters that apply to a dataset (decision 0015 §4): every
   * card on it is narrowed to them and shows them as locked chips.
   */
  readonly pageFilters?: (dataset: string) => readonly QueryFilter[];
  /**
   * How each answer was read: with it, the card's footer becomes "How
   * this was answered", with reading chips, thumbs and Report a problem.
   * The app's chat has it; the embed doesn't, so end users keep "How it's
   * calculated" (0024 §1).
   */
  readonly readings?: AnswerReadings;
};

const AnswerSourceContext = createContext<AnswerSource | null>(null);

/** The line a dataset adds to an answer's details, e.g. "Latest version of each row: …". */
export function useDatasetNote(dataset: string): string | undefined {
  const notes = useContext(AnswerSourceContext)?.datasetNotes;
  return notes && Object.hasOwn(notes, dataset) ? notes[dataset] : undefined;
}

export function AnswerSourceProvider({
  source,
  children,
}: {
  source: AnswerSource;
  children: ReactNode;
}) {
  return <AnswerSourceContext.Provider value={source}>{children}</AnswerSourceContext.Provider>;
}

/** The source the nearest provider gives. */
/** The host's readings, or none: outside a source, or in the embed. */
export function useAnswerReadings(): AnswerReadings | undefined {
  return useContext(AnswerSourceContext)?.readings;
}

export function useAnswerSource(): AnswerSource {
  const source = useContext(AnswerSourceContext);
  if (!source) throw new Error("Answer cards must be used inside <AnswerSourceProvider>.");
  return source;
}

/** How long a card's rows are reused, e.g. when a chat is opened again. */
const CACHE_MS = 5 * 60_000;
/**
 * Queries a source runs at once. The gateway queues a burst for a free slot,
 * so this only keeps one browser from crowding the queue.
 */
const CONCURRENT = 4;
/**
 * Each source's own queue, and its recent rows (the newest 50), so reopening a
 * chat or switching threads doesn't re-query. Dashboard tiles queue apart.
 */
const perSource = new WeakMap<
  AnswerSource["runQuery"],
  { readonly queue: QueryQueue; readonly cache: RecentCache<AnswerRows> }
>();
function sourceQueue(runQuery: AnswerSource["runQuery"]) {
  let found = perSource.get(runQuery);
  if (!found) {
    found = {
      queue: createQueryQueue(CONCURRENT),
      cache: createRecentCache<AnswerRows>({ ttlMs: CACHE_MS, max: 50 }),
    };
    perSource.set(runQuery, found);
  }
  return found;
}

/** A source's answer as rows plus the request that served them, if it said. */
function answerRows(result: readonly Row[] | AnswerRows): AnswerRows {
  return Array.isArray(result) ? { rows: result } : (result as AnswerRows);
}

/**
 * Runs a card's query, and once more after a short wait if the source refuses
 * for too many requests or says a second try can pass (a time or memory limit
 * hit while the customer's ClickHouse was busy).
 */
async function runOnce(
  runQuery: AnswerSource["runQuery"],
  dataset: string,
  query: DatasetQuery,
  signal: AbortSignal,
): Promise<AnswerRows> {
  const execute = async () => {
    const result = answerRows(await runQuery(dataset, transformExecutionQuery(query), signal));
    const from = transformedFromFirstRows(query, result.rows.length, result.page);
    return {
      ...result,
      rows: applyQueryTransforms(result.rows, query.transforms),
      ...(from !== null ? { transformedFrom: from } : {}),
    };
  };
  try {
    return await execute();
  } catch (error) {
    const again =
      (error as AnswerQueryError | null)?.retryable === true ||
      /too many/i.test((error as Error)?.message ?? "");
    if (signal.aborted || !again) throw error;
    await new Promise((resolve) => setTimeout(resolve, 2_000));
    return execute();
  }
}

export function useAnswerData(
  answer: Pick<Answer, "dataset" | "query">,
  /** Off until the card is near the viewport; recent rows still show at once. */
  { enabled = true }: { readonly enabled?: boolean } = {},
) {
  const { runQuery } = useAnswerSource();
  const { queue, cache } = sourceQueue(runQuery);
  const key = JSON.stringify([answer.dataset, answer.query]);
  const { value, error, loading, retry } = useQueuedQuery({
    key,
    queue,
    cache,
    enabled,
    run: (signal) => {
      const [dataset, query] = JSON.parse(key) as [string, DatasetQuery];
      return runOnce(runQuery, dataset, query, signal);
    },
  });
  const requestId = value?.requestId ?? (error as AnswerQueryError | null)?.requestId;
  return {
    rows: value?.rows ?? null,
    error:
      loading || value ? null : error instanceof Error ? error.message : "The query could not run.",
    /** The gateway's code for a failure, when the source said (`AnswerQueryError`). */
    errorCode:
      loading || value ? undefined : ((error as AnswerQueryError | null)?.code ?? undefined),
    /** The app request behind what the card shows now, when the source said. */
    requestId: typeof requestId === "string" ? requestId : undefined,
    /** When `hasMore`, the rows are only the first page of the result. */
    page: value?.page,
    /** Set when compare or topN transforms covered only the first rows (`AnswerRows`). */
    transformedFrom: value?.transformedFrom,
    loading,
    retry,
  };
}

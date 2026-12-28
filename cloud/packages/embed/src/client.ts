import { tokenScope } from "./token-scope";
import {
  embedRequestError,
  type ChartDisplay,
  type DashboardCompare,
  type Dashboard,
  type DashboardDocument,
  type DashboardSummary,
  type DashboardTile,
  type DashboardVersion,
  type DateRange,
  type SharedFilter,
  type DatasetQuery,
  type EmbedCatalog,
  type MessageUsage,
  type QueryFilter,
  type Row,
  type TileResult,
  type ThreadItem,
  type ThreadSummary,
  type TurnEvent,
} from "./protocol";
import type { EmbedToken } from "./token";

export type { EmbedToken };

export interface EmbedClientOptions {
  /** The project's customer API domain, e.g. `https://acme-analytics.hypequery.app`. */
  readonly baseUrl: string;
  /**
   * Returns a fresh end-user token: the host calls its own backend, which mints
   * one (or returns its identity provider's JWT). Called again before expiry
   * and after a 401.
   */
  readonly getToken: () => Promise<EmbedToken>;
  readonly fetch?: typeof fetch;
}

/** What servers that don't state a period keep an unused thread for. */
const DEFAULT_RETENTION_DAYS = 90;

/** Refresh this long before a token's stated expiry. */
const REFRESH_MARGIN_MS = 60_000;

/**
 * A stated expiry as epoch milliseconds, or null when it can't be read (the
 * token is then kept until a 401, as when none is stated). A number below
 * 1e11 is a JWT `exp` in seconds: as milliseconds it would be in early 1973.
 */
function expiryMs(expiresAt: string | number | Date): number | null {
  const ms =
    typeof expiresAt === "number" && expiresAt < 1e11
      ? expiresAt * 1_000
      : new Date(expiresAt).getTime();
  return Number.isFinite(ms) ? ms : null;
}

/**
 * Talks to a project's embed endpoints as one end user. Tokens come from the
 * host and are kept in memory only: never in storage, cookies or URLs.
 */
export class EmbedClient {
  readonly #baseUrl: string;
  readonly #getToken: () => Promise<EmbedToken>;
  readonly #fetch: typeof fetch;
  #token: { value: string; refreshAt: number } | null = null;
  #pending: Promise<string> | null = null;
  /** What the current token lets its holder see (`tokenScope`). */
  #identity: string | null = null;
  #identityVersion = 0;
  readonly #identityListeners = new Set<() => void>();

  /**
   * Goes up each time a new token may let its holder see something else: a
   * JWT whose claims (person, tenant, permission set, attributes) changed, or
   * any new opaque token. Whatever was fetched before is then dropped. Not
   * counted for the first token.
   */
  get identityVersion(): number {
    return this.#identityVersion;
  }

  /** Calls `listener` when `identityVersion` goes up; returns the unsubscribe. */
  onIdentityChange(listener: () => void): () => void {
    this.#identityListeners.add(listener);
    return () => this.#identityListeners.delete(listener);
  }

  constructor(options: EmbedClientOptions) {
    this.#baseUrl = options.baseUrl.replace(/\/+$/, "");
    this.#getToken = options.getToken;
    this.#fetch = options.fetch ?? ((...args) => fetch(...args));
  }

  async #currentToken(force = false): Promise<string> {
    if (!force && this.#token && Date.now() < this.#token.refreshAt) return this.#token.value;
    this.#pending ??= this.#getToken()
      .then((minted) => {
        const value = typeof minted === "string" ? minted : minted.token;
        const identity = tokenScope(value);
        if (this.#identity !== null && identity !== this.#identity) {
          this.#identityVersion += 1;
          for (const listener of [...this.#identityListeners]) listener();
        }
        this.#identity = identity;
        const expiresAt =
          typeof minted === "string" || minted.expiresAt === undefined
            ? null
            : expiryMs(minted.expiresAt);
        this.#token = {
          value,
          refreshAt: expiresAt === null ? Number.POSITIVE_INFINITY : expiresAt - REFRESH_MARGIN_MS,
        };
        return value;
      })
      .finally(() => {
        this.#pending = null;
      });
    return this.#pending;
  }

  /** One authenticated request, retried once with a fresh token after a 401. */
  async request(path: string, init: RequestInit = {}): Promise<Response> {
    const send = async (token: string) =>
      this.#fetch(`${this.#baseUrl}${path}`, {
        ...init,
        headers: {
          ...(init.body !== undefined ? { "content-type": "application/json" } : {}),
          ...Object.fromEntries(new Headers(init.headers)),
          authorization: `Bearer ${token}`,
        },
      });
    let response = await send(await this.#currentToken());
    if (response.status === 401) response = await send(await this.#currentToken(true));
    return response;
  }

  async #json<T>(path: string, init: RequestInit = {}): Promise<T> {
    const response = await this.request(path, init);
    const body: unknown = await response.json().catch(() => null);
    if (!response.ok) throw embedRequestError(response, body, "The request failed.");
    return body as T;
  }

  async listThreads(): Promise<readonly ThreadSummary[]> {
    return (await this.threadList()).threads;
  }

  /** The end user's threads, and how many days an unused one is kept. */
  async threadList(): Promise<{
    readonly threads: readonly ThreadSummary[];
    readonly retentionDays: number;
  }> {
    const { threads, retentionDays = DEFAULT_RETENTION_DAYS } = await this.#json<{
      threads: ThreadSummary[];
      retentionDays?: number;
    }>("/embed/threads");
    return { threads, retentionDays };
  }

  async createThread(title?: string): Promise<ThreadSummary> {
    return (
      await this.#json<{ thread: ThreadSummary }>("/embed/threads", {
        method: "POST",
        body: JSON.stringify(title === undefined ? {} : { title }),
      })
    ).thread;
  }

  async getThread(threadId: string): Promise<{
    readonly id: string;
    readonly title: string;
    readonly items: readonly ThreadItem[];
    /**
     * A reply is still running on the server (e.g. the page reloaded mid-reply);
     * `items` hold what it stored so far. Absent from servers that predate it.
     */
    readonly running?: boolean;
  }> {
    return (
      await this.#json<{
        thread: { id: string; title: string; items: ThreadItem[]; running?: boolean };
      }>(`/embed/threads/${encodeURIComponent(threadId)}`)
    ).thread;
  }

  /**
   * Stops the reply running in a thread. The server keeps what it did so far;
   * closing the stream alone doesn't stop it. False when none was running.
   */
  async stopTurn(threadId: string): Promise<boolean> {
    return (
      await this.#json<{ stopped: boolean }>(
        `/embed/threads/${encodeURIComponent(threadId)}/stop`,
        { method: "POST" },
      )
    ).stopped;
  }

  /**
   * Tells the team an answer looks wrong: the person's own words, for
   * one of their own answers. The team sees it with the question and answer
   * title; the server never accepts another person's answer.
   */
  async reportAnswer(answerId: string, text: string): Promise<void> {
    await this.#json("/embed/threads/feedback", {
      method: "POST",
      body: JSON.stringify({ answerId, text }),
    });
  }

  async deleteThread(threadId: string): Promise<void> {
    await this.#json(`/embed/threads/${encodeURIComponent(threadId)}`, { method: "DELETE" });
  }

  /** Asks a question; yields the assistant's turn as it streams. */
  async *sendMessage(
    threadId: string,
    text: string,
    signal?: AbortSignal,
    context: {
      /** The dashboard open beside the chat, so "add this" has a target. */
      readonly dashboardId?: string | null;
      /** The host page's filters (decision 0015 §4): the assistant's queries are narrowed to them. */
      readonly pageFilters?: readonly QueryFilter[];
    } = {},
  ): AsyncGenerator<TurnEvent> {
    const response = await this.request(`/embed/threads/${encodeURIComponent(threadId)}/messages`, {
      method: "POST",
      body: JSON.stringify({
        text,
        ...(context.dashboardId ? { dashboardId: context.dashboardId } : {}),
        ...(context.pageFilters?.length ? { pageFilters: context.pageFilters } : {}),
      }),
      ...(signal ? { signal } : {}),
    });
    if (!response.ok || !response.body)
      throw embedRequestError(
        response,
        await response.json().catch(() => null),
        "The assistant is unavailable.",
      );
    yield* turnEvents(response.body);
  }

  /**
   * Rejoins the reply still running in a thread (e.g. after the page reloaded
   * or the chat remounted): its events from the start, then live. Null when
   * there's nothing to rejoin, or the server can't replay it; then read the
   * thread again until it stops `running`.
   */
  async resumeTurn(
    threadId: string,
    signal?: AbortSignal,
  ): Promise<AsyncGenerator<TurnEvent> | null> {
    const response = await this.request(`/embed/threads/${encodeURIComponent(threadId)}/stream`, {
      ...(signal ? { signal } : {}),
    });
    if (response.status !== 200 || !response.body) return null;
    return turnEvents(response.body);
  }

  /** Runs a dataset query as the end user, for an answer card or a tile. */
  async runQuery(
    dataset: string,
    query: DatasetQuery,
    signal?: AbortSignal,
  ): Promise<readonly Row[]> {
    return (
      await this.#json<{ data: Row[] }>("/embed/query", {
        method: "POST",
        body: JSON.stringify({ dataset, query }),
        ...(signal ? { signal } : {}),
      })
    ).data;
  }

  /** Runs one saved dashboard tile through the canonical endpoint. */
  async runDashboardTile(
    dashboardId: string,
    tileId: string,
    body: {
      readonly view?: {
        readonly filters: readonly SharedFilter[];
        readonly dateRange?: DateRange | null;
        /** Each tile over time beside its previous period or year (AN-V2). */
        readonly compare?: DashboardCompare;
      };
      readonly page?: { readonly offset: number; readonly limit: number };
      readonly sort?: { readonly field: string; readonly direction: "asc" | "desc" };
      readonly refreshedAt?: number;
      readonly pageFilters?: readonly QueryFilter[];
    },
    signal?: AbortSignal,
  ): Promise<TileResult> {
    return this.#json<TileResult>(
      `/embed/dashboards/${encodeURIComponent(dashboardId)}/tiles/${encodeURIComponent(tileId)}/query`,
      {
        method: "POST",
        body: JSON.stringify(body),
        ...(signal ? { signal } : {}),
      },
    );
  }

  /** Runs an unsaved dashboard tile as the end user. */
  async runDraftTile(
    tile: DashboardTile,
    body: Parameters<EmbedClient["runDashboardTile"]>[2],
    signal?: AbortSignal,
    display?: ChartDisplay,
  ): Promise<TileResult> {
    return this.#json<TileResult>("/embed/tiles/query", {
      method: "POST",
      body: JSON.stringify({ tile, ...(display ? { display } : {}), ...body }),
      ...(signal ? { signal } : {}),
    });
  }

  /** The datasets and fields the end user may query, and their permission set's switches. */
  async getCatalog(signal?: AbortSignal): Promise<EmbedCatalog> {
    return this.#json<EmbedCatalog>("/embed/catalog", signal ? { signal } : {});
  }

  /** The end user's dashboards, or (`"shared"`) those shared in their tenant. */
  async listDashboards(scope: "mine" | "shared" = "mine"): Promise<readonly DashboardSummary[]> {
    return (
      await this.#json<{ dashboards: DashboardSummary[] }>(
        scope === "shared" ? "/embed/dashboards?scope=shared" : "/embed/dashboards",
      )
    ).dashboards;
  }

  async getDashboard(dashboardId: string, signal?: AbortSignal): Promise<Dashboard> {
    return (
      await this.#json<{ dashboard: Dashboard }>(
        `/embed/dashboards/${encodeURIComponent(dashboardId)}`,
        signal ? { signal } : {},
      )
    ).dashboard;
  }

  async createDashboard(document: DashboardDocument): Promise<Dashboard> {
    return (
      await this.#json<{ dashboard: Dashboard }>("/embed/dashboards", {
        method: "POST",
        body: JSON.stringify({ document }),
      })
    ).dashboard;
  }

  /** Saves a revision, refusing a stale `expectedRevision` rather than overwriting it. */
  async saveDashboard(
    dashboardId: string,
    document: DashboardDocument,
    expectedRevision: number,
  ): Promise<Dashboard> {
    return (
      await this.#json<{ dashboard: Dashboard }>(
        `/embed/dashboards/${encodeURIComponent(dashboardId)}`,
        { method: "PUT", body: JSON.stringify({ document, expectedRevision }) },
      )
    ).dashboard;
  }

  async deleteDashboard(dashboardId: string): Promise<void> {
    await this.#json(`/embed/dashboards/${encodeURIComponent(dashboardId)}`, { method: "DELETE" });
  }

  async shareDashboard(dashboardId: string, shared: boolean): Promise<boolean> {
    return (
      await this.#json<{ shared: boolean }>(
        `/embed/dashboards/${encodeURIComponent(dashboardId)}/share`,
        { method: shared ? "POST" : "DELETE" },
      )
    ).shared;
  }

  async duplicateDashboard(dashboardId: string): Promise<Dashboard> {
    return (
      await this.#json<{ dashboard: Dashboard }>(
        `/embed/dashboards/${encodeURIComponent(dashboardId)}/duplicate`,
        { method: "POST" },
      )
    ).dashboard;
  }

  async listDashboardVersions(dashboardId: string): Promise<readonly DashboardVersion[]> {
    return (
      await this.#json<{ versions: DashboardVersion[] }>(
        `/embed/dashboards/${encodeURIComponent(dashboardId)}/versions`,
      )
    ).versions;
  }

  async getDashboardVersion(
    dashboardId: string,
    revision: number,
  ): Promise<DashboardVersion & { readonly document: DashboardDocument }> {
    return (
      await this.#json<{ version: DashboardVersion & { document: DashboardDocument } }>(
        `/embed/dashboards/${encodeURIComponent(dashboardId)}/versions/${revision}`,
      )
    ).version;
  }

  /** The end user's messages today against their limits. */
  async getUsage(signal?: AbortSignal): Promise<MessageUsage> {
    return (await this.#json<{ messages: MessageUsage }>("/embed/usage", signal ? { signal } : {}))
      .messages;
  }
}

/** A streamed turn's NDJSON lines as events. */
async function* turnEvents(body: ReadableStream<Uint8Array>): AsyncGenerator<TurnEvent> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";
      for (const line of lines) if (line.trim()) yield JSON.parse(line) as TurnEvent;
    }
    if (buffer.trim()) yield JSON.parse(buffer) as TurnEvent;
  } finally {
    await reader.cancel().catch(() => undefined);
  }
}

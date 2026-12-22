"use client";
import { createContext, useContext, useState, type ReactNode } from "react";
import type { AnswerRows } from "./answer-source";
import type { TileResult } from "./dashboard/lib/tile-result";
import {
  createInFlight,
  createQueryQueue,
  createRecentCache,
  type InFlight,
  type QueryQueue,
  type RecentCache,
} from "./use-queued-query";

/** One kind of query's queue, recent results and shared in-flight runs. */
export type QueryLane<T> = {
  readonly queue: QueryQueue;
  readonly cache: RecentCache<T>;
  readonly share: InFlight<T>;
};

function lane<T>(concurrent: number, ttlMs: number, max: number): QueryLane<T> {
  return {
    queue: createQueryQueue(concurrent),
    cache: createRecentCache<T>({ ttlMs, max }),
    share: createInFlight<T>(),
  };
}

/**
 * Everything one mounted embed (or one app chat or dashboard) has fetched
 * recently, held in memory only. Each kind of query queues apart, so a busy
 * dashboard never holds up a chat's cards. Keys name everything a result
 * depends on within the store; who is asking, and the host page's filters,
 * are the store itself: when either changes, the owner makes a new store,
 * so a result still in flight for the old one never lands in the new one.
 */
export function createQueryStore() {
  return {
    /** Answer cards' rows: reused for five minutes, e.g. when a chat is opened again. */
    answers: lane<AnswerRows>(4, 5 * 60_000, 50),
    /** Dashboard and draft tiles: paging back, or a tile remounting, shows at once. */
    tiles: lane<TileResult>(4, 30_000, 100),
    /** Funnels and retention, in answers, saved tiles and the tile editor's preview. */
    events: lane<AnswerRows>(4, 5 * 60_000, 50),
  };
}

export type QueryStore = ReturnType<typeof createQueryStore>;

const QueryStoreContext = createContext<QueryStore | null>(null);

/** Gives `store` to everything inside it. */
export function QueryStoreProvider({
  store,
  children,
}: {
  store: QueryStore;
  children: ReactNode;
}) {
  return <QueryStoreContext.Provider value={store}>{children}</QueryStoreContext.Provider>;
}

/**
 * The store an answer or dashboard source runs through: the nearest one,
 * unless `separate` (the source runs queries some other way than the one
 * around it, e.g. the tile editor previewing against staging inside a
 * published dashboard), or there is none above (the app's own chat and
 * dashboards, without `EmbedProvider`). Then one of its own, for as long as
 * it stays mounted, so rows never cross between the two.
 */
export function SourceQueryStore({
  separate,
  children,
}: {
  separate: boolean;
  children: ReactNode;
}) {
  const parent = useContext(QueryStoreContext);
  const inherit = parent !== null && !separate;
  const [own, setOwn] = useState<QueryStore | null>(() => (inherit ? null : createQueryStore()));
  if (inherit) return <>{children}</>;
  if (own === null) {
    const created = createQueryStore();
    setOwn(created);
    return <QueryStoreContext.Provider value={created}>{children}</QueryStoreContext.Provider>;
  }
  return <QueryStoreContext.Provider value={own}>{children}</QueryStoreContext.Provider>;
}

/** The nearest store, or null outside one. */
export function useOptionalQueryStore(): QueryStore | null {
  return useContext(QueryStoreContext);
}

export function useQueryStore(): QueryStore {
  const store = useContext(QueryStoreContext);
  if (!store)
    throw new Error("Queries must run inside <EmbedProvider> or an answer or dashboard source.");
  return store;
}

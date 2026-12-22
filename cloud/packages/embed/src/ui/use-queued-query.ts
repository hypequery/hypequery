"use client";
import { useEffect, useState } from "react";

/**
 * Running many small queries from one page: answer cards in a chat,
 * tiles on a dashboard. Each host keeps its own queue and cache, so a busy
 * dashboard never holds up a chat's cards; the hook runs one query through
 * them and reports it.
 */

/**
 * Runs at most `concurrent` jobs at once; the rest wait in order. A finished
 * job hands its slot straight to the next one waiting, so a job queued later
 * never starts first. A job whose `signal` aborts while it waits leaves the
 * line and rejects, and never runs.
 */
export function createQueryQueue(concurrent = 4) {
  let active = 0;
  const waiting: (() => void)[] = [];
  const aborted = (signal: AbortSignal) =>
    signal.reason ?? new DOMException("The query was cancelled.", "AbortError");
  return async function queued<T>(work: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    if (signal?.aborted) throw aborted(signal);
    if (active < concurrent) active += 1;
    else
      await new Promise<void>((resolve, reject) => {
        const leave = () => {
          const at = waiting.indexOf(turn);
          if (at >= 0) waiting.splice(at, 1);
          reject(aborted(signal!));
        };
        const turn = () => {
          signal?.removeEventListener("abort", leave);
          resolve();
        };
        waiting.push(turn);
        signal?.addEventListener("abort", leave, { once: true });
      });
    try {
      return await work();
    } finally {
      const next = waiting.shift();
      if (next) next();
      else active -= 1;
    }
  };
}

export type QueryQueue = ReturnType<typeof createQueryQueue>;

/** Results seen recently, by key: each kept `ttlMs`, at most `max`, the oldest written dropped first. */
export function createRecentCache<T>({ ttlMs, max }: { ttlMs: number; max: number }) {
  const entries = new Map<string, { readonly value: T; readonly at: number }>();
  return {
    get(key: string): T | null {
      const entry = entries.get(key);
      return entry && Date.now() - entry.at < ttlMs ? entry.value : null;
    },
    set(key: string, value: T) {
      entries.delete(key);
      if (entries.size >= max) entries.delete(entries.keys().next().value!);
      entries.set(key, { value, at: Date.now() });
    },
    clear() {
      entries.clear();
    },
  };
}

export type RecentCache<T> = ReturnType<typeof createRecentCache<T>>;

/**
 * Identical queries in flight at once share one run: a dashboard whose tiles
 * ask the same thing, or a card remounting mid-query. Each caller can still
 * leave on its own `signal`; the shared run is cancelled only once every
 * caller has left.
 */
export function createInFlight<T>() {
  const running = new Map<
    string,
    { readonly result: Promise<T>; readonly controller: AbortController; callers: number }
  >();
  return function shared(
    key: string,
    start: (signal: AbortSignal) => Promise<T>,
    signal: AbortSignal,
  ): Promise<T> {
    const aborted = () =>
      signal.reason ?? new DOMException("The query was cancelled.", "AbortError");
    if (signal.aborted) return Promise.reject(aborted());
    let entry = running.get(key);
    if (!entry) {
      const controller = new AbortController();
      const result = start(controller.signal);
      const created = { result, controller, callers: 0 };
      running.set(key, created);
      const done = () => {
        if (running.get(key) === created) running.delete(key);
      };
      result.then(done, done);
      entry = created;
    }
    const joined = entry;
    joined.callers += 1;
    return new Promise<T>((resolve, reject) => {
      let left = false;
      const leave = () => {
        left = true;
        joined.callers -= 1;
        if (joined.callers === 0) {
          if (running.get(key) === joined) running.delete(key);
          joined.controller.abort();
        }
        reject(aborted());
      };
      signal.addEventListener("abort", leave, { once: true });
      joined.result.then(
        (value) => {
          signal.removeEventListener("abort", leave);
          if (!left) resolve(value);
        },
        (error: unknown) => {
          signal.removeEventListener("abort", leave);
          if (!left) reject(error);
        },
      );
    });
  };
}

export type InFlight<T> = ReturnType<typeof createInFlight<T>>;

/** A number per cache, so a result is tied to the cache (and so the store) it came from. */
const cacheIds = new WeakMap<object, number>();
let lastCacheId = 0;
function cacheId(cache: object) {
  let id = cacheIds.get(cache);
  if (id === undefined) {
    id = ++lastCacheId;
    cacheIds.set(cache, id);
  }
  return id;
}

/**
 * One query, run through `queue` once `enabled`, answered at once from
 * `cache` when it was seen recently. `key` names everything the query
 * depends on: a new key aborts the old query and runs the new one. Once a
 * request has started, turning `enabled` off doesn't stop it: a tile that
 * scrolls away mid-query still gets its answer. A retry always asks
 * again, past the cache.
 */
export function useQueuedQuery<T>({
  key,
  run,
  queue,
  cache,
  share,
  enabled = true,
}: {
  readonly key: string;
  readonly run: (signal: AbortSignal) => Promise<T>;
  readonly queue: QueryQueue;
  readonly cache: RecentCache<T>;
  /** Joins an identical query already in flight instead of running it again. */
  readonly share?: InFlight<T>;
  readonly enabled?: boolean;
}): {
  readonly value: T | null;
  /** Why the query failed, as it threw. */
  readonly error: unknown;
  readonly loading: boolean;
  readonly retry: () => void;
} {
  // Retries count for the key they were asked for: a new key starts again, from the cache.
  const [retried, setRetried] = useState({ key, count: 0 });
  const attempt = retried.key === key ? retried.count : 0;
  const fresh = attempt === 0 ? cache.get(key) : null;
  // Results are tagged with the request they answer, so "loading" is simply
  // "no result for the current request yet" rather than state set in an effect.
  // Tagged with the cache too: when the store is replaced (someone else, new
  // page filters), a result from the old one never shows, even for the same key.
  const request = `${cacheId(cache)}:${key}#${attempt}`;
  const [result, setResult] = useState<{
    readonly request: string;
    readonly value: T | null;
    readonly error: unknown;
  } | null>(null);
  // The request `enabled` last allowed: it runs to the end whatever `enabled` does next.
  const [armed, setArmed] = useState<string | null>(null);
  if (enabled && fresh === null && armed !== request) setArmed(request);
  const go = armed === request;

  useEffect(() => {
    if (fresh !== null || !go) return;
    const controller = new AbortController();
    // A superseded query still waiting gives up its place in the queue.
    const start = (signal: AbortSignal) => queue(() => run(signal), signal);
    (share ? share(key, start, controller.signal) : start(controller.signal)).then(
      (value) => {
        cache.set(key, value);
        // A superseded run that finished anyway (its runner ignored the abort) never lands.
        if (controller.signal.aborted) return;
        setResult({ request, value, error: null });
      },
      (error: unknown) => {
        if (controller.signal.aborted) return;
        setResult({ request, value: null, error: error ?? new Error("The query could not run.") });
      },
    );
    return () => controller.abort();
    // `request` names everything the query depends on; a host's queue and cache are its own.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [request, go, fresh, queue, cache, share]);

  const current =
    fresh !== null ? { value: fresh, error: null } : result?.request === request ? result : null;
  return {
    value: current?.value ?? null,
    error: current?.error ?? null,
    loading: current === null,
    retry: () => setRetried((last) => ({ key, count: (last.key === key ? last.count : 0) + 1 })),
  };
}

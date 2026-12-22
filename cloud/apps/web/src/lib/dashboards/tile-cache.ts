import { createHash } from "node:crypto";
import type { TileResult } from "./tile-runner";

/**
 * Tile results for a short while: ten viewers opening a dashboard, or
 * one paging back and forth, run each tile's queries once a minute rather
 * than every time. Results are keyed by everything that decides them: the
 * Published activation, the member's data scope, and the query the view and
 * request made. A hit runs nothing on ClickHouse, so it isn't metered.
 *
 * Shared through Redis when the deployment has one (`REDIS_URL`), else held
 * per server instance. The same key asked for twice at once runs once.
 */

/** How long a tile's result is kept when neither the project nor its dataset sets one. */
export const TILE_CACHE_MS = 60_000;
/** The longest a dataset's Cache TTL keeps a tile, whatever it asks: a day. */
export const MAX_TILE_CACHE_MS = 86_400_000;

/**
 * How long one dataset's tile results are kept: the project's setting
 * (Settings › Dashboards) for every dataset when it has one, else the
 * dataset's Cache TTL from code (`endpoint.cacheTtlMs`), else the 60 s
 * default; never longer than the dataset's freshness (`freshness.maxAgeSeconds`)
 * or a day. 0 turns the cache off.
 */
export function tileCacheTtlMs(
  dataset:
    | {
        readonly endpoint?: { readonly cacheTtlMs?: number } | undefined;
        readonly freshness?: { readonly maxAgeSeconds: number } | undefined;
      }
    | undefined,
  /** The project's setting in milliseconds, or null/undefined when it has none. */
  projectMs?: number | null,
): number {
  const valid = (value: unknown): value is number =>
    typeof value === "number" && Number.isFinite(value) && value >= 0;
  const set = dataset?.endpoint?.cacheTtlMs;
  const ttl = valid(projectMs) ? projectMs : valid(set) ? set : TILE_CACHE_MS;
  const fresh = dataset?.freshness?.maxAgeSeconds;
  const bounded = valid(fresh) ? Math.min(ttl, fresh * 1_000) : ttl;
  return Math.min(Math.floor(bounded), MAX_TILE_CACHE_MS);
}
/** Results bigger than this aren't kept: they're rare, and would crowd out the rest. */
const MAX_ENTRY_BYTES = 1_000_000;
const MAX_MEMORY_ENTRIES = 500;

type Entry = { readonly result: TileResult; readonly at: number };

export interface TileResultStore {
  get(key: string): Promise<Entry | null>;
  set(key: string, entry: Entry, ttlMs: number): Promise<void>;
}

/** Per-instance store: the newest entries, each until it expires. */
export function memoryTileStore(limit = MAX_MEMORY_ENTRIES): TileResultStore {
  const entries = new Map<string, Entry & { readonly expires: number }>();
  return {
    async get(key) {
      const entry = entries.get(key);
      if (!entry) return null;
      if (entry.expires <= Date.now()) {
        entries.delete(key);
        return null;
      }
      return entry;
    },
    async set(key, entry, ttlMs) {
      entries.delete(key);
      if (entries.size >= limit) entries.delete(entries.keys().next().value!);
      entries.set(key, { ...entry, expires: Date.now() + ttlMs });
    },
  };
}

/** How often a Redis that stays unreachable is logged: it errors on every reconnect. */
const REDIS_LOG_MS = 60_000;

/** Redis-backed store; any Redis failure reads as a miss, so the tile just runs. */
export function redisTileStore(url: string): TileResultStore {
  let client: Promise<import("redis").RedisClientType | null> | undefined;
  let loggedAt = Number.NEGATIVE_INFINITY;
  const unavailable = (error: unknown) => {
    if (Date.now() - loggedAt < REDIS_LOG_MS) return;
    loggedAt = Date.now();
    console.warn("Tile cache store unavailable; running tiles uncached.", {
      name: (error as Error)?.name,
      code: (error as { code?: unknown })?.code,
    });
  };
  const connect = () =>
    (client ??= import("redis")
      .then(async ({ createClient }) => {
        const redis = createClient({
          url,
          socket: { connectTimeout: 2_000 },
          // While it reconnects a command fails at once, as a miss, rather than queueing unbounded.
          disableOfflineQueue: true,
        });
        redis.on("error", unavailable);
        await redis.connect();
        return redis as import("redis").RedisClientType;
      })
      .catch((error: unknown) => {
        unavailable(error);
        // Try again on a later request rather than never.
        client = undefined;
        return null;
      }));
  return {
    async get(key) {
      try {
        const raw = await (await connect())?.get(`hq:tile:${key}`);
        return raw ? (JSON.parse(raw) as Entry) : null;
      } catch (error) {
        unavailable(error);
        return null;
      }
    },
    async set(key, entry, ttlMs) {
      try {
        await (await connect())?.set(`hq:tile:${key}`, JSON.stringify(entry), { PX: ttlMs });
      } catch (error) {
        // A result not kept only costs the next viewer a run.
        unavailable(error);
      }
    },
  };
}

/** A stable key for what decides a tile's result. */
export function tileCacheKey(parts: unknown): string {
  return createHash("sha256").update(stableJson(parts)).digest("base64url");
}

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value && typeof value === "object")
    return `{${Object.entries(value)
      .filter(([, item]) => item !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([key, item]) => `${JSON.stringify(key)}:${stableJson(item)}`)
      .join(",")}}`;
  return JSON.stringify(value) ?? "null";
}

export type TileCache = {
  /**
   * The cached result for `key`, unless older than `notBefore` (the viewer
   * asked for fresh numbers); otherwise `run`'s, shared with any run of the
   * same key in flight, and kept `ttlMs` (the cache's own lifetime when
   * absent; 0 keeps nothing).
   *
   * `signal` is the caller's: when it aborts, that caller stops waiting, and
   * the shared run is aborted (through the signal `run` is given) only once
   * every caller waiting on it has.
   */
  readonly through: (
    key: string,
    notBefore: number,
    run: (signal: AbortSignal) => Promise<TileResult>,
    ttlMs?: number,
    signal?: AbortSignal,
  ) => Promise<{ readonly result: TileResult; readonly cached: boolean }>;
};

/** A run in flight, and how many callers still wait on it. */
type Flight = {
  readonly result: Promise<TileResult>;
  /** Every caller left: the run is aborted, and a later caller starts its own. */
  readonly abandon: (reason: unknown) => void;
  waiting: number;
};

export function tileCache(store: TileResultStore, ttlMs = TILE_CACHE_MS): TileCache {
  const inflight = new Map<string, Flight>();
  return {
    async through(key, notBefore, run, keepMs = ttlMs, signal) {
      const hit = keepMs > 0 ? await store.get(key) : null;
      if (hit && hit.at >= notBefore) return { result: hit.result, cached: true };
      const pending = inflight.get(key);
      if (pending) return { result: await waitOn(pending, signal), cached: true };
      const started = Date.now();
      const controller = new AbortController();
      const done = () => {
        if (inflight.get(key) === flight) inflight.delete(key);
      };
      const running = run(controller.signal).finally(done);
      // Kept whoever is still waiting, once the run is done.
      const kept = running.then(async (result) => {
        if (keepMs > 0 && JSON.stringify(result).length <= MAX_ENTRY_BYTES)
          await store.set(key, { result, at: started }, keepMs);
        return result;
      });
      const flight: Flight = {
        result: kept,
        abandon: (reason) => {
          done();
          controller.abort(reason);
        },
        waiting: 0,
      };
      inflight.set(key, flight);
      return { result: await waitOn(flight, signal), cached: false };
    },
  };
}

/** The flight's result for one caller, who stops waiting when its `signal` aborts. */
function waitOn(flight: Flight, signal: AbortSignal | undefined): Promise<TileResult> {
  flight.waiting += 1;
  // A caller that can't leave holds the run to the end.
  if (!signal) return flight.result;
  return new Promise<TileResult>((resolve, reject) => {
    const leave = () => {
      flight.waiting -= 1;
      if (flight.waiting === 0) flight.abandon(signal.reason);
      reject(signal.reason);
    };
    signal.addEventListener("abort", leave, { once: true });
    flight.result.then(resolve, reject).finally(() => signal.removeEventListener("abort", leave));
    if (signal.aborted) leave();
  });
}

let shared: TileCache | undefined;

/** The deployment's tile cache: Redis when configured, else this instance's memory. */
export async function sharedTileCache(): Promise<TileCache> {
  if (shared) return shared;
  const { serverEnvironment } = await import("@/lib/config/server-environment");
  const url = serverEnvironment().redisUrl;
  shared = tileCache(url ? redisTileStore(url) : memoryTileStore());
  return shared;
}

/**
 * Tile runs one dashboard has going at once on this instance: a 24-tile
 * dashboard opened by many viewers queues here, rather than every tile
 * crowding the gateway's admission together.
 */
const PER_DASHBOARD = 6;
const running = new Map<string, { active: number; waiting: (() => void)[] }>();

export async function admitted<T>(dashboard: string, work: () => Promise<T>): Promise<T> {
  const slot = running.get(dashboard) ?? { active: 0, waiting: [] };
  running.set(dashboard, slot);
  if (slot.active >= PER_DASHBOARD)
    await new Promise<void>((resolve) => slot.waiting.push(resolve));
  slot.active += 1;
  try {
    return await work();
  } finally {
    slot.active -= 1;
    const next = slot.waiting.shift();
    if (next) next();
    else if (slot.active === 0) running.delete(dashboard);
  }
}

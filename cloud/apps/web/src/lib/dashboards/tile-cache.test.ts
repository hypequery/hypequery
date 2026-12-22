import { describe, expect, it, vi } from "vitest";
import {
  memoryTileStore,
  redisTileStore,
  tileCache,
  tileCacheTtlMs,
  TILE_CACHE_MS,
} from "./tile-cache";
import type { TileResult } from "./tile-runner";

const redis = vi.hoisted(() => ({
  options: [] as unknown[],
  handlers: new Map<string, (error: unknown) => void>(),
  get: (async () => null) as (key: string) => Promise<string | null>,
}));
vi.mock("redis", () => ({
  createClient: (options: unknown) => {
    redis.options.push(options);
    return {
      on: (event: string, handler: (error: unknown) => void) => redis.handlers.set(event, handler),
      connect: async () => undefined,
      get: (key: string) => redis.get(key),
      set: async () => undefined,
    };
  },
}));

describe("a dataset's own cache time", () => {
  it("uses the dataset's Cache TTL, bounded by its freshness, else 60 s", () => {
    expect(tileCacheTtlMs(undefined)).toBe(TILE_CACHE_MS);
    expect(tileCacheTtlMs({ endpoint: {} })).toBe(TILE_CACHE_MS);
    expect(tileCacheTtlMs({ endpoint: { cacheTtlMs: 300_000 } })).toBe(300_000);
    expect(tileCacheTtlMs({ endpoint: { cacheTtlMs: 0 } })).toBe(0);
    expect(
      tileCacheTtlMs({ endpoint: { cacheTtlMs: 300_000 }, freshness: { maxAgeSeconds: 30 } }),
    ).toBe(30_000);
    expect(tileCacheTtlMs({ freshness: { maxAgeSeconds: 10 } })).toBe(10_000);
    expect(tileCacheTtlMs({ endpoint: { cacheTtlMs: 9e12 } })).toBe(86_400_000);
  });

  it("uses the project's setting for every dataset when it has one", () => {
    const dataset = { endpoint: { cacheTtlMs: 300_000 } };
    expect(tileCacheTtlMs(dataset, 120_000)).toBe(120_000);
    expect(tileCacheTtlMs(undefined, 0)).toBe(0);
    expect(tileCacheTtlMs(dataset, null)).toBe(300_000);
    // Still bounded by the dataset's freshness and a day.
    expect(tileCacheTtlMs({ freshness: { maxAgeSeconds: 30 } }, 120_000)).toBe(30_000);
    expect(tileCacheTtlMs(undefined, 9e12)).toBe(86_400_000);
  });

  it("keeps nothing for a time of 0, and keeps a set time's result", async () => {
    const store = memoryTileStore();
    const cache = tileCache(store);
    const result = { rows: [] } as unknown as TileResult;
    const run = vi.fn(async () => result);
    await cache.through("off", 0, run, 0);
    expect((await cache.through("off", 0, run, 0)).cached).toBe(false);
    expect(run).toHaveBeenCalledTimes(2);
    await cache.through("on", 0, run, 300_000);
    expect((await cache.through("on", 0, run, 300_000)).cached).toBe(true);
    expect(run).toHaveBeenCalledTimes(3);
  });
});

describe("a run shared by callers asking at once", () => {
  const result = { rows: [], notes: [] } as unknown as TileResult;
  /** A run held until resolved, which rejects when its signal aborts. */
  const held = () => {
    let resolve!: (value: TileResult) => void;
    let signal!: AbortSignal;
    const run = vi.fn(
      (given: AbortSignal) =>
        new Promise<TileResult>((done, fail) => {
          signal = given;
          resolve = done;
          given.addEventListener("abort", () => fail(given.reason));
        }),
    );
    return { run, resolve: (value: TileResult) => resolve(value), signal: () => signal };
  };

  it("keeps running for the others when the caller that started it leaves", async () => {
    const cache = tileCache(memoryTileStore());
    const { run, resolve, signal } = held();
    const first = new AbortController();
    const second = new AbortController();
    const starting = cache.through("k", 0, run, undefined, first.signal);
    await vi.waitFor(() => expect(run).toHaveBeenCalledOnce());
    const joining = cache.through("k", 0, run, undefined, second.signal);
    await Promise.resolve();
    first.abort(new DOMException("Gone.", "AbortError"));
    await expect(starting).rejects.toThrow("Gone.");
    expect(signal().aborted).toBe(false);
    resolve(result);
    expect(await joining).toEqual({ result, cached: true });
    expect(run).toHaveBeenCalledOnce();
    // Kept for the next viewer, though the caller that started it left.
    expect((await cache.through("k", 0, run)).cached).toBe(true);
  });

  it("aborts the run once every caller has left, and a later caller runs afresh", async () => {
    const cache = tileCache(memoryTileStore());
    const { run, signal } = held();
    const first = new AbortController();
    const second = new AbortController();
    const starting = cache.through("k", 0, run, undefined, first.signal);
    await vi.waitFor(() => expect(run).toHaveBeenCalledOnce());
    const joining = cache.through("k", 0, run, undefined, second.signal);
    await Promise.resolve();
    first.abort();
    second.abort();
    await expect(starting).rejects.toBeDefined();
    await expect(joining).rejects.toBeDefined();
    expect(signal().aborted).toBe(true);
    const later = vi.fn(async () => result);
    expect(await cache.through("k", 0, later)).toEqual({ result, cached: false });
  });
});

describe("the Redis store", () => {
  it("fails a command at once while Redis is away, as a miss, and says so once a while", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const store = redisTileStore("redis://cache:6379");
    redis.get = async () => {
      throw Object.assign(new Error("The client is closed"), { code: "ECONNRESET" });
    };
    expect(await store.get("k")).toBeNull();
    expect(redis.options).toEqual([expect.objectContaining({ disableOfflineQueue: true })]);
    // Reconnecting errors again and again: one line, not one per attempt.
    redis.handlers.get("error")?.(new Error("Socket closed unexpectedly"));
    expect(await store.get("k")).toBeNull();
    expect(warn).toHaveBeenCalledOnce();
    expect(warn).toHaveBeenCalledWith("Tile cache store unavailable; running tiles uncached.", {
      name: "Error",
      code: "ECONNRESET",
    });
    warn.mockRestore();
  });
});

import { describe, expect, it, vi } from "vitest";
import { connectionKey, createConnectionCache, isSupersededConnectionKey } from "./caches.js";

/** The connection a pool serves, beside its credential generation. */
const connection = {
  host: "https://clickhouse.example.com:8443",
  database: "analytics",
  username: "reader",
};

describe("ClickHouse connection cache", () => {
  it("closes evicted connections and drains remaining pools on shutdown", async () => {
    const first = { close: vi.fn(async () => undefined) };
    const second = { close: vi.fn(async () => undefined) };
    const cache = createConnectionCache(1);

    cache.insertAndAcquire("first", first).release();
    cache.insertAndAcquire("second", second).release();
    await vi.waitFor(() => expect(first.close).toHaveBeenCalledTimes(1));
    expect(second.close).not.toHaveBeenCalled();

    await cache.closeAll();
    expect(second.close).toHaveBeenCalledTimes(1);
  });

  it("retires an evicted pool until its final active invocation releases it", async () => {
    const first = { close: vi.fn(async () => undefined) };
    const second = { close: vi.fn(async () => undefined) };
    const cache = createConnectionCache(1);

    const firstLease = cache.insertAndAcquire("first", first);
    const secondLease = cache.insertAndAcquire("second", second);
    secondLease.release();
    expect(cache.acquire("first")).toBeUndefined();
    expect(first.close).not.toHaveBeenCalled();

    firstLease.release();
    firstLease.release();
    await vi.waitFor(() => expect(first.close).toHaveBeenCalledTimes(1));
    await cache.closeAll();
    expect(second.close).toHaveBeenCalledTimes(1);
  });

  it("forces retired active pools closed after the shutdown drain", async () => {
    const first = { close: vi.fn(async () => undefined) };
    const cache = createConnectionCache(1);
    const lease = cache.insertAndAcquire("first", first);

    await cache.closeAll();
    expect(first.close).toHaveBeenCalledTimes(1);
    lease.release();
    expect(first.close).toHaveBeenCalledTimes(1);
  });

  // Credential rotation: the old generation stops taking work immediately and
  // closes once its in-flight invocations finish, not when the LRU evicts it.
  it("retires a superseded credential generation as soon as its users release it", async () => {
    const old = { close: vi.fn(async () => undefined) };
    const rotated = { close: vi.fn(async () => undefined) };
    const otherProject = { close: vi.fn(async () => undefined) };
    const cache = createConnectionCache(32);
    const oldKey = connectionKey({
      ...connection,
      projectId: "env-1",
      secretId: "secret-1",
      secretUpdatedAt: "2026-09-15T00:00:00.000Z",
    });
    const otherKey = connectionKey({
      ...connection,
      projectId: "env-2",
      secretId: "secret-9",
      secretUpdatedAt: "2026-09-01T00:00:00.000Z",
    });
    const current = {
      ...connection,
      projectId: "env-1",
      secretId: "secret-2",
      secretUpdatedAt: "2026-09-16T00:00:00.000Z",
    };
    const inFlight = cache.insertAndAcquire(oldKey, old);
    cache.insertAndAcquire(otherKey, otherProject).release();

    cache
      .insertAndAcquire(connectionKey(current), rotated, (other) =>
        isSupersededConnectionKey(other, current),
      )
      .release();

    expect(cache.acquire(oldKey)).toBeUndefined();
    expect(old.close).not.toHaveBeenCalled();
    inFlight.release();
    await vi.waitFor(() => expect(old.close).toHaveBeenCalledTimes(1));
    expect(rotated.close).not.toHaveBeenCalled();
    expect(otherProject.close).not.toHaveBeenCalled();
    expect(cache.acquire(otherKey)).toBeDefined();
  });

  it("only treats an older generation of the same project as superseded", () => {
    const current = {
      ...connection,
      projectId: "env-1",
      secretId: "secret",
      secretUpdatedAt: "2026-09-16T00:00:00.000Z",
    };
    const key = (projectId: string, secretUpdatedAt: string) =>
      connectionKey({ ...connection, projectId, secretId: "secret", secretUpdatedAt });

    expect(isSupersededConnectionKey(key("env-1", "2026-09-15T00:00:00.000Z"), current)).toBe(true);
    expect(isSupersededConnectionKey(key("env-1", "2026-09-16T00:00:00.000Z"), current)).toBe(
      false,
    );
    expect(isSupersededConnectionKey(key("env-1", "2026-09-17T00:00:00.000Z"), current)).toBe(
      false,
    );
    expect(isSupersededConnectionKey(key("env-2", "2026-09-15T00:00:00.000Z"), current)).toBe(
      false,
    );
  });

  it("keys a pool by its connection too, so a changed default database misses the cache", () => {
    const current = {
      ...connection,
      projectId: "env-1",
      secretId: "secret",
      secretUpdatedAt: "2026-09-16T00:00:00.000Z",
    };
    const before = connectionKey({ ...current, database: "analytics" });
    const after = connectionKey({ ...current, database: "warehouse" });

    expect(before).not.toBe(after);
    // The same secret generation, built for the connection as it was: stale.
    expect(isSupersededConnectionKey(before, { ...current, database: "warehouse" })).toBe(true);
    expect(isSupersededConnectionKey(after, { ...current, database: "warehouse" })).toBe(false);
    // Another secret with the same timestamp still can't be ordered.
    expect(
      isSupersededConnectionKey(connectionKey({ ...current, secretId: "other" }), current),
    ).toBe(false);
  });
});

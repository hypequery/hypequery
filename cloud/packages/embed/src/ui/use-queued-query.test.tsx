// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { createQueryQueue, createRecentCache, useQueuedQuery } from "./use-queued-query";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

/** A promise settled from outside, to hold a query in flight. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => (resolve = done));
  return { promise, resolve };
}

describe("the recent cache", () => {
  it("forgets a result once it is older than its time to live", () => {
    vi.useFakeTimers();
    const cache = createRecentCache<string>({ ttlMs: 1_000, max: 10 });
    cache.set("a", "rows");
    vi.advanceTimersByTime(999);
    expect(cache.get("a")).toBe("rows");
    vi.advanceTimersByTime(1);
    expect(cache.get("a")).toBeNull();
  });

  it("drops the oldest written past its cap; writing again makes a key newest", () => {
    const cache = createRecentCache<number>({ ttlMs: 60_000, max: 2 });
    cache.set("a", 1);
    cache.set("b", 2);
    cache.set("a", 3);
    cache.set("c", 4);
    expect(cache.get("b")).toBeNull();
    expect(cache.get("a")).toBe(3);
    expect(cache.get("c")).toBe(4);
    cache.clear();
    expect(cache.get("a")).toBeNull();
  });
});

describe("the query queue", () => {
  it("runs at most its concurrency at once, the rest in order", async () => {
    const queue = createQueryQueue(2);
    const held = [deferred<void>(), deferred<void>(), deferred<void>()];
    const started: number[] = [];
    const runs = held.map((job, index) =>
      queue(async () => {
        started.push(index);
        await job.promise;
        return index;
      }),
    );
    await Promise.resolve();
    expect(started).toEqual([0, 1]);
    held[1]!.resolve();
    await runs[1];
    await waitFor(() => expect(started).toEqual([0, 1, 2]));
    held[0]!.resolve();
    held[2]!.resolve();
    expect(await Promise.all(runs)).toEqual([0, 1, 2]);
  });

  it("never runs more than its cap, and starts the waiting in the order they came", async () => {
    const queue = createQueryQueue(2);
    const held = Array.from({ length: 6 }, () => deferred<void>());
    const started: number[] = [];
    let running = 0;
    let most = 0;
    const runs = held.map((job, index) =>
      queue(async () => {
        started.push(index);
        running += 1;
        most = Math.max(most, running);
        await job.promise;
        running -= 1;
      }),
    );
    // Finish the earliest running each time, so every waiting job gets a turn.
    for (let next = 0; next < held.length; next += 1) {
      await waitFor(() => expect(started.length).toBeGreaterThan(next));
      held[next]!.resolve();
      await runs[next];
    }
    expect(started).toEqual([0, 1, 2, 3, 4, 5]);
    expect(most).toBe(2);
  });

  it("drops a waiting job whose signal aborts, which never runs and frees no slot twice", async () => {
    const queue = createQueryQueue(1);
    const first = deferred<void>();
    const started: string[] = [];
    const controller = new AbortController();
    const running = queue(async () => {
      started.push("first");
      await first.promise;
    });
    const cancelled = queue(async () => {
      started.push("cancelled");
    }, controller.signal);
    const last = queue(async () => {
      started.push("last");
    });
    controller.abort();
    await expect(cancelled).rejects.toMatchObject({ name: "AbortError" });
    first.resolve();
    await running;
    await last;
    expect(started).toEqual(["first", "last"]);
    // The slot is free again: a new job starts at once.
    const again = vi.fn(async () => "ran");
    expect(await queue(again)).toBe("ran");
  });

  it("frees the slot of a running job that aborts, so the next starts", async () => {
    const queue = createQueryQueue(1);
    const controller = new AbortController();
    const inFlight = queue(
      () =>
        new Promise<never>((_, reject) =>
          controller.signal.addEventListener("abort", () => reject(new Error("aborted"))),
        ),
      controller.signal,
    );
    const next = queue(async () => "next");
    controller.abort();
    await expect(inFlight).rejects.toThrow("aborted");
    expect(await next).toBe("next");
  });

  it("refuses a job whose signal has already aborted", async () => {
    const queue = createQueryQueue(1);
    const work = vi.fn(async () => "ran");
    await expect(queue(work, AbortSignal.abort())).rejects.toBeDefined();
    expect(work).not.toHaveBeenCalled();
    expect(await queue(work)).toBe("ran");
  });
});

describe("useQueuedQuery", () => {
  const setup = () => ({
    queue: createQueryQueue(4),
    cache: createRecentCache<string>({ ttlMs: 60_000, max: 10 }),
  });

  it("answers from the cache at once, and a retry asks again past it", async () => {
    const { queue, cache } = setup();
    cache.set("k", "cached");
    const run = vi.fn(async () => "fresh");
    const { result } = renderHook(() => useQueuedQuery({ key: "k", run, queue, cache }));
    expect(result.current).toMatchObject({ value: "cached", loading: false });
    expect(run).not.toHaveBeenCalled();
    act(() => result.current.retry());
    await waitFor(() => expect(result.current.value).toBe("fresh"));
    expect(run).toHaveBeenCalledOnce();
  });

  it("answers a later key from the cache after a retry of an earlier one", async () => {
    const { queue, cache } = setup();
    cache.set("two", "cached");
    const run = vi.fn(async () => "fresh");
    const { result, rerender } = renderHook(
      ({ key }) => useQueuedQuery({ key, run, queue, cache }),
      { initialProps: { key: "one" } },
    );
    await waitFor(() => expect(result.current.value).toBe("fresh"));
    act(() => result.current.retry());
    await waitFor(() => expect(run).toHaveBeenCalledTimes(2));
    rerender({ key: "two" });
    expect(result.current).toMatchObject({ value: "cached", loading: false });
    expect(run).toHaveBeenCalledTimes(2);
  });

  it("waits until enabled, and reports a failure", async () => {
    const { queue, cache } = setup();
    const run = vi.fn(async () => {
      throw new Error("nope");
    });
    const { result, rerender } = renderHook(
      ({ enabled }) => useQueuedQuery({ key: "k", run, queue, cache, enabled }),
      { initialProps: { enabled: false } },
    );
    expect(result.current.loading).toBe(true);
    expect(run).not.toHaveBeenCalled();
    rerender({ enabled: true });
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect((result.current.error as Error).message).toBe("nope");
    expect(result.current.value).toBeNull();
  });

  it("aborts the query a new key replaces, and shows only the new one", async () => {
    const { queue, cache } = setup();
    const signals: AbortSignal[] = [];
    const first = deferred<string>();
    const run = vi.fn(async (signal: AbortSignal) => {
      signals.push(signal);
      return signals.length === 1 ? first.promise : "second";
    });
    const { result, rerender } = renderHook(
      ({ key }) => useQueuedQuery({ key, run, queue, cache }),
      { initialProps: { key: "one" } },
    );
    await waitFor(() => expect(signals).toHaveLength(1));
    rerender({ key: "two" });
    await waitFor(() => expect(result.current.value).toBe("second"));
    expect(signals[0]!.aborted).toBe(true);
    first.resolve("first");
    await Promise.resolve();
    expect(result.current.value).toBe("second");
  });

  it("finishes a started query when disabled, and holds a new key until enabled", async () => {
    const { queue, cache } = setup();
    const signals: AbortSignal[] = [];
    const first = deferred<string>();
    const run = vi.fn(async (signal: AbortSignal) => {
      signals.push(signal);
      return signals.length === 1 ? first.promise : "second";
    });
    const { result, rerender } = renderHook(
      ({ key, enabled }) => useQueuedQuery({ key, run, queue, cache, enabled }),
      { initialProps: { key: "one", enabled: true } },
    );
    await waitFor(() => expect(signals).toHaveLength(1));
    // The tile scrolls away mid-query: the query still lands.
    rerender({ key: "one", enabled: false });
    expect(signals[0]!.aborted).toBe(false);
    await act(async () => first.resolve("first"));
    expect(result.current.value).toBe("first");
    // A filter changes while it's off screen: nothing runs until it's back.
    rerender({ key: "two", enabled: false });
    await Promise.resolve();
    expect(run).toHaveBeenCalledTimes(1);
    expect(result.current.loading).toBe(true);
    rerender({ key: "two", enabled: true });
    await waitFor(() => expect(result.current.value).toBe("second"));
    expect(run).toHaveBeenCalledTimes(2);
  });
});

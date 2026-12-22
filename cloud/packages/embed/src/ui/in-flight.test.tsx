// @vitest-environment jsdom
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, renderHook, waitFor } from "@testing-library/react";
import { createInFlight } from "./use-queued-query";
import { createQueryStore, QueryStoreProvider } from "./query-store";
import { useEventAnalysisData } from "./event-answer-card";

afterEach(cleanup);

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => (resolve = done));
  return { promise, resolve };
}

describe("identical queries in flight", () => {
  it("share one run", async () => {
    const shared = createInFlight<string>();
    const held = deferred<string>();
    const start = vi.fn(() => held.promise);
    const a = shared("k", start, new AbortController().signal);
    const b = shared("k", start, new AbortController().signal);
    held.resolve("rows");
    await expect(a).resolves.toBe("rows");
    await expect(b).resolves.toBe("rows");
    expect(start).toHaveBeenCalledOnce();
    // Finished: the next one runs again.
    await shared("k", async () => "again", new AbortController().signal);
    expect(start).toHaveBeenCalledOnce();
  });

  it("let one caller leave without cancelling the run for the rest", async () => {
    const shared = createInFlight<string>();
    const held = deferred<string>();
    let runSignal!: AbortSignal;
    const start = (signal: AbortSignal) => {
      runSignal = signal;
      return held.promise;
    };
    const leaving = new AbortController();
    const a = shared("k", start, leaving.signal);
    const b = shared("k", start, new AbortController().signal);
    leaving.abort();
    await expect(a).rejects.toThrow();
    expect(runSignal.aborted).toBe(false);
    held.resolve("rows");
    await expect(b).resolves.toBe("rows");
  });

  it("cancel the run once every caller has left, and start afresh after", async () => {
    const shared = createInFlight<string>();
    let runSignal!: AbortSignal;
    const start = vi.fn((signal: AbortSignal) => {
      runSignal = signal;
      return new Promise<string>(() => {});
    });
    const one = new AbortController();
    const two = new AbortController();
    const a = shared("k", start, one.signal);
    const b = shared("k", start, two.signal);
    one.abort();
    two.abort();
    await expect(a).rejects.toThrow();
    await expect(b).rejects.toThrow();
    expect(runSignal.aborted).toBe(true);
    void shared("k", start, new AbortController().signal);
    expect(start).toHaveBeenCalledTimes(2);
  });

  it("run once for two cards asking the same thing at once", async () => {
    const store = createQueryStore();
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryStoreProvider store={store}>{children}</QueryStoreProvider>
    );
    const held = deferred<{ step: string }[]>();
    const run = vi.fn(() => held.promise);
    const first = renderHook(() => useEventAnalysisData({ key: ["answer", "same"], run }), {
      wrapper,
    });
    const second = renderHook(() => useEventAnalysisData({ key: ["answer", "same"], run }), {
      wrapper,
    });
    held.resolve([{ step: "signup" }]);
    await waitFor(() => expect(first.result.current.rows).toEqual([{ step: "signup" }]));
    await waitFor(() => expect(second.result.current.rows).toEqual([{ step: "signup" }]));
    expect(run).toHaveBeenCalledOnce();
  });
});

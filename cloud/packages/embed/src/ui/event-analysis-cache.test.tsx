// @vitest-environment jsdom
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, renderHook, waitFor } from "@testing-library/react";
import { useEventAnalysisData } from "./event-answer-card";
import { createQueryStore, QueryStoreProvider } from "./query-store";
import type { EventOperation } from "./dashboard/lib/event-tile";

afterEach(cleanup);

const operation = { kind: "funnel", steps: [] } as unknown as EventOperation;

describe("event analysis results", () => {
  it("are kept apart for an answer, a saved tile and a preview of the same operation", async () => {
    const store = createQueryStore();
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryStoreProvider store={store}>{children}</QueryStoreProvider>
    );
    const chat = vi.fn(async () => [{ step: "signup", users: 100 }]);
    const tile = vi.fn(async () => [{ step: "signup", users: 7 }]);
    const first = renderHook(
      () => useEventAnalysisData({ key: ["answer", "events", operation], run: chat }),
      { wrapper },
    );
    await waitFor(() =>
      expect(first.result.current.rows).toEqual([{ step: "signup", users: 100 }]),
    );

    const second = renderHook(
      () => useEventAnalysisData({ key: ["tile", "d1", "t1", "events", operation], run: tile }),
      { wrapper },
    );
    await waitFor(() => expect(second.result.current.rows).toEqual([{ step: "signup", users: 7 }]));
    expect(tile).toHaveBeenCalledTimes(1);

    // The same answer asking again is answered from the store.
    const again = renderHook(
      () => useEventAnalysisData({ key: ["answer", "events", operation], run: chat }),
      { wrapper },
    );
    expect(again.result.current.rows).toEqual([{ step: "signup", users: 100 }]);
    expect(chat).toHaveBeenCalledTimes(1);
  });

  it("says so where funnels and retention can't run", () => {
    const store = createQueryStore();
    const { result } = renderHook(
      () => useEventAnalysisData({ key: ["answer", "events", operation], run: undefined }),
      {
        wrapper: ({ children }: { children: ReactNode }) => (
          <QueryStoreProvider store={store}>{children}</QueryStoreProvider>
        ),
      },
    );
    expect(result.current.error).toBe("Funnels and retention can't run here.");
    expect(result.current.loading).toBe(false);
  });
});

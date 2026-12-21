// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, renderHook, waitFor } from "@testing-library/react";
import { useEventAnalysisData } from "./event-answer-card";
import type { EventOperation } from "./dashboard/lib/event-tile";

afterEach(cleanup);

const operation = { kind: "funnel", steps: [] } as unknown as EventOperation;

describe("event analysis results", () => {
  it("never answer one runner from rows another runner fetched", async () => {
    const chat = vi.fn(async () => [{ step: "signup", users: 100 }]);
    const tile = vi.fn(async () => [{ step: "signup", users: 7 }]);
    const first = renderHook(() =>
      useEventAnalysisData({ runner: chat, key: ["events", operation], run: chat }),
    );
    await waitFor(() =>
      expect(first.result.current.rows).toEqual([{ step: "signup", users: 100 }]),
    );

    const second = renderHook(() =>
      useEventAnalysisData({ runner: tile, key: ["events", operation], run: tile }),
    );
    await waitFor(() => expect(second.result.current.rows).toEqual([{ step: "signup", users: 7 }]));
    expect(tile).toHaveBeenCalledTimes(1);

    // The same runner asking again is answered from its own cache.
    const again = renderHook(() =>
      useEventAnalysisData({ runner: chat, key: ["events", operation], run: chat }),
    );
    expect(again.result.current.rows).toEqual([{ step: "signup", users: 100 }]);
    expect(chat).toHaveBeenCalledTimes(1);
  });
});

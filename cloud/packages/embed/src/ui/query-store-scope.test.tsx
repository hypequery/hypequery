// @vitest-environment jsdom
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, renderHook, waitFor } from "@testing-library/react";
import { AnswerSourceProvider, useAnswerData, type AnswerSource } from "./answer-source";
import { createQueryStore, QueryStoreProvider, type QueryStore } from "./query-store";
import { useKeptResult } from "./result-frame";

afterEach(cleanup);

const answer = { dataset: "orders", query: { measures: ["revenue"] } } as never;
const sourceOf = (runQuery: AnswerSource["runQuery"]) => ({ runQuery }) as unknown as AnswerSource;

describe("a source inside another", () => {
  it("that runs queries differently keeps its rows apart (staging inside published)", async () => {
    const published = vi.fn(async () => [{ from: "published" }]);
    const staging = vi.fn(async () => [{ from: "staging" }]);
    const store = createQueryStore();
    const outer = ({ children }: { children: ReactNode }) => (
      <QueryStoreProvider store={store}>
        <AnswerSourceProvider source={sourceOf(published)}>{children}</AnswerSourceProvider>
      </QueryStoreProvider>
    );
    const first = renderHook(() => useAnswerData(answer), { wrapper: outer });
    await waitFor(() => expect(first.result.current.rows).toEqual([{ from: "published" }]));

    const inner = ({ children }: { children: ReactNode }) =>
      outer({
        children: (
          <AnswerSourceProvider source={sourceOf(staging)}>{children}</AnswerSourceProvider>
        ),
      });
    const second = renderHook(() => useAnswerData(answer), { wrapper: inner });
    expect(second.result.current.rows).toBeNull();
    await waitFor(() => expect(second.result.current.rows).toEqual([{ from: "staging" }]));
    expect(staging).toHaveBeenCalledOnce();
  });

  it("that runs queries the same way shares the store around it", async () => {
    const runQuery = vi.fn(async () => [{ from: "published" }]);
    const store = createQueryStore();
    const outer = ({ children }: { children: ReactNode }) => (
      <QueryStoreProvider store={store}>
        <AnswerSourceProvider source={sourceOf(runQuery)}>{children}</AnswerSourceProvider>
      </QueryStoreProvider>
    );
    const first = renderHook(() => useAnswerData(answer), { wrapper: outer });
    await waitFor(() => expect(first.result.current.rows).not.toBeNull());
    const inner = ({ children }: { children: ReactNode }) =>
      outer({
        children: (
          <AnswerSourceProvider source={{ ...sourceOf(runQuery), showQuery: false }}>
            {children}
          </AnswerSourceProvider>
        ),
      });
    const second = renderHook(() => useAnswerData(answer), { wrapper: inner });
    expect(second.result.current.rows).toEqual([{ from: "published" }]);
    expect(runQuery).toHaveBeenCalledOnce();
  });
});

describe("a kept result", () => {
  it("is dropped with the store it came from", () => {
    let store: QueryStore = createQueryStore();
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryStoreProvider store={store}>{children}</QueryStoreProvider>
    );
    const { result, rerender } = renderHook(
      ({ rows }: { rows: string[] | null }) => useKeptResult(rows, (kept) => [kept]),
      { wrapper, initialProps: { rows: ["first person's"] as string[] | null } },
    );
    rerender({ rows: null });
    // Still loading in the same store: the last rows stay.
    expect(result.current).toEqual(["first person's"]);
    store = createQueryStore();
    rerender({ rows: null });
    expect(result.current).toBeNull();
  });
});

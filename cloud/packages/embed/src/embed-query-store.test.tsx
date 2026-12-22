// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { EmbedClient } from "./client";
import { EmbedProvider } from "./context";
import { useAnswerData } from "./hooks";
import type { QueryFilter } from "./protocol";
import { useQueryStore } from "./ui/query-store";

afterEach(cleanup);

/** A client whose person can be switched, as a host signing someone else in would. */
function switchableClient() {
  const listeners = new Set<() => void>();
  let identityVersion = 0;
  let person = "first";
  const client = {
    get identityVersion() {
      return identityVersion;
    },
    onIdentityChange: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    getUsage: vi.fn(async () => null),
    getCatalog: vi.fn(async () => ({ datasets: [], permissions: {} })),
    runQuery: vi.fn(async () => [{ person }]),
    switchTo(next: string) {
      person = next;
      identityVersion += 1;
      for (const listener of listeners) listener();
    },
  };
  return client;
}

function wrapperFor(client: ReturnType<typeof switchableClient>, pageFilters: QueryFilter[] = []) {
  return function Wrapper({ children }: { children: ReactNode }) {
    return (
      <EmbedProvider client={client as unknown as EmbedClient} pageFilters={pageFilters}>
        {children}
      </EmbedProvider>
    );
  };
}

const answer = { dataset: "orders", query: { measures: ["revenue"] } };

describe("what an embed fetched recently", () => {
  it("is dropped when the token comes to be for someone else", async () => {
    const client = switchableClient();
    const { result } = renderHook(() => useAnswerData(answer as never), {
      wrapper: wrapperFor(client),
    });
    await waitFor(() => expect(result.current.rows).toEqual([{ person: "first" }]));
    act(() => client.switchTo("second"));
    // Loading for the new person: the old person's rows don't stay meanwhile.
    expect(result.current.rows).toBeNull();
    expect(result.current.loading).toBe(true);
    await waitFor(() => expect(result.current.rows).toEqual([{ person: "second" }]));
    expect(client.runQuery).toHaveBeenCalledTimes(2);
  });

  it("isn't shown when the new person's query fails", async () => {
    const client = switchableClient();
    const { result } = renderHook(() => useAnswerData(answer as never), {
      wrapper: wrapperFor(client),
    });
    await waitFor(() => expect(result.current.rows).toEqual([{ person: "first" }]));
    client.runQuery.mockRejectedValueOnce(new Error("Not allowed."));
    act(() => client.switchTo("second"));
    await waitFor(() => expect(result.current.error).toBe("Not allowed."));
    expect(result.current.rows).toBeNull();
  });

  it("is kept across renders, and replaced when the page filters change", () => {
    const client = switchableClient();
    let filters: QueryFilter[] = [];
    const Wrapper = ({ children }: { children: ReactNode }) => (
      <EmbedProvider client={client as unknown as EmbedClient} pageFilters={filters}>
        {children}
      </EmbedProvider>
    );
    const { result, rerender } = renderHook(() => useQueryStore(), { wrapper: Wrapper });
    const first = result.current;
    // Equal filters in a new array are the same filters.
    filters = [];
    rerender();
    expect(result.current).toBe(first);
    filters = [{ dimension: "account", operator: "eq", value: "acme" } as unknown as QueryFilter];
    rerender();
    expect(result.current).not.toBe(first);
  });
});

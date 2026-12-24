// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { useLoaded } from "./use-loaded";

afterEach(cleanup);

/** A read whose answers the test gives, in any order. */
function answers() {
  const calls: { resolve: (value: string) => void; reject: (failure: unknown) => void }[] = [];
  const read = () =>
    new Promise<string>((resolve, reject) => {
      calls.push({ resolve, reject });
    });
  return { calls, read };
}

describe("useLoaded", () => {
  it("reads once on mount", async () => {
    const read = vi.fn(async () => "a");
    const { result, rerender } = renderHook(() => useLoaded(read));
    expect(result.current.data).toBeUndefined();
    await waitFor(() => expect(result.current.data).toBe("a"));
    rerender();
    expect(read).toHaveBeenCalledOnce();
  });

  it("waits until it's enabled", async () => {
    const read = vi.fn(async () => "a");
    const { result, rerender } = renderHook(({ enabled }) => useLoaded(read, { enabled }), {
      initialProps: { enabled: false },
    });
    expect(read).not.toHaveBeenCalled();
    rerender({ enabled: true });
    await waitFor(() => expect(result.current.data).toBe("a"));
  });

  it("shows only the latest read, whichever answers first", async () => {
    const { calls, read } = answers();
    const { result } = renderHook(() => useLoaded(read));
    act(() => void result.current.reload());
    await act(async () => calls[1]!.resolve("new"));
    await act(async () => calls[0]!.resolve("old"));
    expect(result.current.data).toBe("new");
  });

  it("keeps the data when a later read fails, and clears the error on the next", async () => {
    const { calls, read } = answers();
    const { result } = renderHook(() => useLoaded(read, { fallback: "Could not load." }));
    await act(async () => calls[0]!.resolve("a"));
    act(() => void result.current.reload());
    await act(async () => calls[1]!.reject(null));
    expect(result.current).toMatchObject({ data: "a", error: "Could not load." });
    act(() => void result.current.reload());
    expect(result.current.error).toBeNull();
  });

  it("drops the answer to a read it no longer needs", async () => {
    const first = answers();
    const second = answers();
    const { result, rerender } = renderHook(({ read }) => useLoaded(read), {
      initialProps: { read: first.read },
    });
    rerender({ read: second.read });
    await act(async () => first.calls[0]!.resolve("first"));
    expect(result.current.data).toBeUndefined();
    await act(async () => second.calls[0]!.resolve("second"));
    expect(result.current.data).toBe("second");
  });
});

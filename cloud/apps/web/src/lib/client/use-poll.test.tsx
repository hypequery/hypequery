// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { usePoll } from "./use-poll";

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

it("polls at the delay each round returns and stops on null", async () => {
  const poll = vi
    .fn()
    .mockResolvedValueOnce(1_000)
    .mockResolvedValueOnce(1_000)
    .mockResolvedValue(null);
  renderHook(() => usePoll("key", poll));
  await act(() => vi.advanceTimersByTimeAsync(0));
  expect(poll).toHaveBeenCalledTimes(1);
  await act(() => vi.advanceTimersByTimeAsync(2_000));
  expect(poll).toHaveBeenCalledTimes(3);
  await act(() => vi.advanceTimersByTimeAsync(10_000));
  expect(poll).toHaveBeenCalledTimes(3);
});

it("retries failures with backoff and shows the error only once retries run out", async () => {
  const poll = vi.fn().mockRejectedValue(new Error("Could not load."));
  const { result } = renderHook(() => usePoll("key", poll, { retries: 2, baseDelayMs: 100 }));
  await act(() => vi.advanceTimersByTimeAsync(0));
  expect(result.current.error).toBeNull();
  await act(() => vi.advanceTimersByTimeAsync(100)); // first retry
  expect(poll).toHaveBeenCalledTimes(2);
  expect(result.current.error).toBeNull();
  await act(() => vi.advanceTimersByTimeAsync(199));
  expect(poll).toHaveBeenCalledTimes(2);
  await act(() => vi.advanceTimersByTimeAsync(1)); // second retry, doubled
  expect(poll).toHaveBeenCalledTimes(3);
  expect(result.current.error).toBe("Could not load.");
  await act(() => vi.advanceTimersByTimeAsync(60_000));
  expect(poll).toHaveBeenCalledTimes(3);
  // Refresh starts again and clears the error once a round succeeds.
  poll.mockResolvedValue(null);
  act(() => result.current.refresh());
  expect(result.current.error).toBeNull();
  await act(() => vi.advanceTimersByTimeAsync(0));
  expect(poll).toHaveBeenCalledTimes(4);
});

it("recovers after a failure and resets the failure count", async () => {
  const poll = vi
    .fn()
    .mockRejectedValueOnce(new Error("blip"))
    .mockResolvedValueOnce(500)
    .mockRejectedValueOnce(new Error("blip"))
    .mockResolvedValue(null);
  const { result } = renderHook(() => usePoll("key", poll, { retries: 1, baseDelayMs: 100 }));
  await act(() => vi.advanceTimersByTimeAsync(2_000));
  expect(poll).toHaveBeenCalledTimes(4);
  expect(result.current.error).toBeNull();
});

it("does nothing while the key is null and stops when unmounted", async () => {
  const poll = vi.fn().mockResolvedValue(1_000);
  const { rerender, unmount } = renderHook(({ key }) => usePoll(key, poll), {
    initialProps: { key: null as string | null },
  });
  await act(() => vi.advanceTimersByTimeAsync(5_000));
  expect(poll).not.toHaveBeenCalled();
  rerender({ key: "key" });
  await act(() => vi.advanceTimersByTimeAsync(0));
  expect(poll).toHaveBeenCalledTimes(1);
  unmount();
  await act(() => vi.advanceTimersByTimeAsync(5_000));
  expect(poll).toHaveBeenCalledTimes(1);
});

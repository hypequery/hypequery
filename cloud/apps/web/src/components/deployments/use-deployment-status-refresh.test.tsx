// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const refresh = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));

import {
  DEPLOYMENT_STATUS_URL,
  STATUS_POLL_IDLE_MS,
  STATUS_POLL_IN_PROGRESS_MS,
  useDeploymentStatusRefresh,
} from "./use-deployment-status-refresh";

type Status = { token: string; revision: string | null; inProgress: boolean };
const fetchMock = vi.fn();
let visibility: DocumentVisibilityState = "visible";

function respondWith(...statuses: Status[]) {
  for (const status of statuses) {
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify(status), { status: 200 }));
  }
}
const idle = (token: string, revision: string | null = "rev-1"): Status => ({
  token,
  revision,
  inProgress: false,
});
const busy = (token: string): Status => ({ token, revision: "rev-1", inProgress: true });
const rendered = { revision: "rev-1", inProgress: false };

function setVisibility(next: DocumentVisibilityState) {
  visibility = next;
  document.dispatchEvent(new Event("visibilitychange"));
}

beforeEach(() => {
  vi.useFakeTimers();
  refresh.mockReset();
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
  visibility = "visible";
  vi.spyOn(document, "visibilityState", "get").mockImplementation(() => visibility);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("refreshes only when the status token changes", async () => {
  respondWith(idle("a"), idle("a"), idle("b"), idle("b"));
  renderHook(() => useDeploymentStatusRefresh(rendered));
  await act(() => vi.advanceTimersByTimeAsync(0));
  expect(fetchMock).toHaveBeenCalledTimes(1);
  expect(fetchMock).toHaveBeenCalledWith(
    DEPLOYMENT_STATUS_URL,
    expect.objectContaining({ cache: "no-store" }),
  );
  expect(refresh).not.toHaveBeenCalled();
  await act(() => vi.advanceTimersByTimeAsync(STATUS_POLL_IDLE_MS));
  expect(fetchMock).toHaveBeenCalledTimes(2);
  expect(refresh).not.toHaveBeenCalled();
  await act(() => vi.advanceTimersByTimeAsync(STATUS_POLL_IDLE_MS));
  expect(fetchMock).toHaveBeenCalledTimes(3);
  expect(refresh).toHaveBeenCalledTimes(1);
  await act(() => vi.advanceTimersByTimeAsync(STATUS_POLL_IDLE_MS));
  expect(fetchMock).toHaveBeenCalledTimes(4);
  expect(refresh).toHaveBeenCalledTimes(1);
});

it("refreshes on the first poll when the page was rendered from older state", async () => {
  respondWith(idle("a", "rev-2"));
  renderHook(() => useDeploymentStatusRefresh(rendered));
  await act(() => vi.advanceTimersByTimeAsync(0));
  expect(refresh).toHaveBeenCalledTimes(1);
});

it("polls faster while a deployment is in progress", async () => {
  respondWith(busy("a"), busy("a"), idle("b"));
  fetchMock.mockImplementation(async () => new Response(JSON.stringify(idle("b"))));
  renderHook(() => useDeploymentStatusRefresh({ revision: "rev-1", inProgress: true }));
  await act(() => vi.advanceTimersByTimeAsync(0));
  expect(fetchMock).toHaveBeenCalledTimes(1);
  await act(() => vi.advanceTimersByTimeAsync(STATUS_POLL_IN_PROGRESS_MS));
  expect(fetchMock).toHaveBeenCalledTimes(2);
  await act(() => vi.advanceTimersByTimeAsync(STATUS_POLL_IN_PROGRESS_MS));
  expect(fetchMock).toHaveBeenCalledTimes(3);
  expect(refresh).toHaveBeenCalledTimes(1);
  // Idle again: the next poll waits the longer interval.
  await act(() => vi.advanceTimersByTimeAsync(STATUS_POLL_IDLE_MS - 1));
  expect(fetchMock).toHaveBeenCalledTimes(3);
  await act(() => vi.advanceTimersByTimeAsync(1));
  expect(fetchMock).toHaveBeenCalledTimes(4);
});

it("pauses while the tab is hidden and checks at once when it returns", async () => {
  fetchMock.mockImplementation(async () => new Response(JSON.stringify(idle("a"))));
  renderHook(() => useDeploymentStatusRefresh(rendered));
  await act(() => vi.advanceTimersByTimeAsync(0));
  expect(fetchMock).toHaveBeenCalledTimes(1);
  act(() => setVisibility("hidden"));
  await act(() => vi.advanceTimersByTimeAsync(60_000));
  expect(fetchMock).toHaveBeenCalledTimes(1);
  fetchMock.mockImplementation(async () => new Response(JSON.stringify(idle("b"))));
  act(() => setVisibility("visible"));
  await act(() => vi.advanceTimersByTimeAsync(0));
  expect(fetchMock).toHaveBeenCalledTimes(2);
  expect(refresh).toHaveBeenCalledTimes(1);
});

it("backs off on errors and keeps polling", async () => {
  fetchMock
    .mockResolvedValueOnce(new Response("{}", { status: 500 }))
    .mockRejectedValueOnce(new TypeError("offline"))
    .mockImplementation(async () => new Response(JSON.stringify(idle("a"))));
  renderHook(() => useDeploymentStatusRefresh(rendered));
  await act(() => vi.advanceTimersByTimeAsync(0));
  expect(fetchMock).toHaveBeenCalledTimes(1);
  await act(() => vi.advanceTimersByTimeAsync(1_000));
  expect(fetchMock).toHaveBeenCalledTimes(2);
  await act(() => vi.advanceTimersByTimeAsync(1_999));
  expect(fetchMock).toHaveBeenCalledTimes(2);
  await act(() => vi.advanceTimersByTimeAsync(1));
  expect(fetchMock).toHaveBeenCalledTimes(3);
  expect(refresh).not.toHaveBeenCalled();
  await act(() => vi.advanceTimersByTimeAsync(STATUS_POLL_IDLE_MS));
  expect(fetchMock).toHaveBeenCalledTimes(4);
});

it("aborts and stops polling when unmounted", async () => {
  fetchMock.mockImplementation(async () => new Response(JSON.stringify(idle("a"))));
  const { unmount } = renderHook(() => useDeploymentStatusRefresh(rendered));
  await act(() => vi.advanceTimersByTimeAsync(0));
  const signal = fetchMock.mock.calls[0]?.[1]?.signal as AbortSignal;
  unmount();
  expect(signal.aborted).toBe(true);
  await act(() => vi.advanceTimersByTimeAsync(60_000));
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

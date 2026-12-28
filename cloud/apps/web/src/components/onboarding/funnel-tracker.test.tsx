// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useOnboardingStep } from "./funnel-tracker";
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
it("tracks the workspace setup step until first deployment ends", () => {
  vi.useFakeTimers();
  const fetcher = vi.fn().mockResolvedValue({ ok: true });
  vi.stubGlobal("fetch", fetcher);
  const { rerender } = renderHook(({ active }) => useOnboardingStep(active ? "model" : undefined), {
    initialProps: { active: true },
  });
  expect(fetcher).toHaveBeenCalledTimes(1);
  expect(JSON.parse(fetcher.mock.calls[0]![1].body)).toEqual({ step: "model", event: "entered" });
  act(() => vi.advanceTimersByTime(60000));
  expect(fetcher).toHaveBeenCalledTimes(2);
  rerender({ active: false });
  act(() => vi.advanceTimersByTime(60000));
  expect(fetcher).toHaveBeenCalledTimes(2);
});

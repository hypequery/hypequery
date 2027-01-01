// @vitest-environment jsdom
import { act, cleanup, fireEvent, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { usePrinting } from "./use-printing";

const print = vi.fn();
beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("print", print);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  print.mockClear();
});

const wait = (ms: number) => act(() => vi.advanceTimersByTime(ms));

it("prints once every tile has run, and goes back after the dialog closes", () => {
  const grid = { current: document.createElement("div") };
  grid.current.innerHTML = '<div aria-busy="true"></div>';
  const { result } = renderHook(() => usePrinting(grid, true));
  act(() => result.current.print());
  wait(5_000);
  expect(print).not.toHaveBeenCalled();
  grid.current.innerHTML = "";
  wait(1_000);
  expect(print).toHaveBeenCalledOnce();
  expect(result.current.printing).toBe(true);
  act(() => void window.dispatchEvent(new Event("afterprint")));
  expect(result.current.printing).toBe(false);
});

it("prints what it has when a tile never finishes", () => {
  const grid = { current: document.createElement("div") };
  grid.current.innerHTML = '<div aria-busy="true"></div>';
  const { result } = renderHook(() => usePrinting(grid, true));
  act(() => result.current.print());
  wait(31_000);
  expect(print).toHaveBeenCalledOnce();
});

it("takes the browser's print shortcut only where asked", () => {
  const grid = { current: document.createElement("div") };
  const off = renderHook(() => usePrinting(grid, false));
  expect(fireEvent.keyDown(document, { key: "p", metaKey: true })).toBe(true);
  expect(off.result.current.printing).toBe(false);
  const on = renderHook(() => usePrinting(grid, true));
  expect(fireEvent.keyDown(document, { key: "p", metaKey: true })).toBe(false);
  expect(on.result.current.printing).toBe(true);
});

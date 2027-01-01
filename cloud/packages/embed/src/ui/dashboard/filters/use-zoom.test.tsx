// @vitest-environment jsdom
import { useState } from "react";
import { act, renderHook } from "@testing-library/react";
import { expect, it } from "vitest";
import type { DateRange } from "../lib/date-range";
import { useZoom } from "./use-zoom";

const START: DateRange = { preset: "last_90_days" } as DateRange;
const may = { from: "2026-05-01", to: "2026-05-31" };
const week = { from: "2026-05-04", to: "2026-05-10" };

const open = (initial: DateRange | null) =>
  renderHook(() => {
    const [range, setRange] = useState(initial);
    return { range, setRange, ...useZoom(range, setRange) };
  }).result;

it("goes back to the range from before the first drag, however far in", () => {
  const view = open(START);
  expect(view.current.resetZoom).toBeNull();
  act(() => view.current.zoom(may));
  act(() => view.current.zoom(week));
  expect(view.current.range).toEqual(week);
  act(() => view.current.resetZoom!());
  expect(view.current.range).toEqual(START);
  expect(view.current.resetZoom).toBeNull();
});

it("goes back to no range, and ends once other dates are picked", () => {
  const view = open(null);
  act(() => view.current.zoom(may));
  act(() => view.current.resetZoom!());
  expect(view.current.range).toBeNull();
  act(() => view.current.zoom(may));
  act(() => view.current.setRange(week));
  expect(view.current.resetZoom).toBeNull();
});

"use client";

import { useState } from "react";
import type { DateRange } from "../lib/date-range";

const same = (a: DateRange | null, b: DateRange | null) => JSON.stringify(a) === JSON.stringify(b);

/**
 * Dragging across a chart sets the dashboard's date range; this remembers the
 * range it replaced, so one click goes back. Zooming further in still resets
 * to where it started, and picking other dates ends the zoom.
 */
export function useZoom(range: DateRange | null, setRange: (range: DateRange | null) => void) {
  const [zoomed, setZoomed] = useState<{ to: DateRange; before: DateRange | null } | null>(null);
  const current = zoomed && same(range, zoomed.to) ? zoomed : null;
  return {
    zoom: (to: DateRange) => {
      setZoomed({ to, before: current ? current.before : range });
      setRange(to);
    },
    /** Null unless the range is one that was dragged to. */
    resetZoom: current ? () => setRange(current.before) : null,
  };
}

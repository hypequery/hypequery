"use client";

import { useState } from "react";
import { monthOf, type Month } from "./calendar";

export type Days = { readonly from: string; readonly to: string };

/**
 * Days picked on a calendar: the first click starts a range, the second ends
 * it. `start` is the first click while the second is awaited.
 */
export function useDayRange(initial: () => Days) {
  const [range, setRange] = useState(() => {
    const days = initial();
    return { days, start: null as string | null, month: monthOf(days.to) };
  });
  return {
    days: range.days,
    month: range.month,
    setMonth: (month: Month) => setRange({ ...range, month }),
    /** Shows the month a day is in, forgetting a range half picked. */
    showMonthOf: (day: string) => setRange({ ...range, start: null, month: monthOf(day) }),
    pick: (day: string) => {
      const { start } = range;
      if (start === null) return setRange({ ...range, start: day, days: { from: day, to: day } });
      const days = start <= day ? { from: start, to: day } : { from: day, to: start };
      setRange({ ...range, start: null, days });
    },
  };
}

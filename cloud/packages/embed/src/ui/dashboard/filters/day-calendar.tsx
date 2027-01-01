"use client";

import { RiArrowLeftSLine as Previous, RiArrowRightSLine as Next } from "@remixicon/react";
import { Button, IconButton } from "../../button";
import { cn } from "../../utils";
import { WEEKDAYS, dayLabel, monthGrid, monthLabel, shiftMonth, type Month } from "./calendar";
import type { Days } from "./use-day-range";

/** A range of days, and a month of a calendar to pick them on (`useDayRange`). */
export function DayCalendar({
  days,
  month,
  onMonth,
  onDay,
}: {
  days: Days;
  month: Month;
  onMonth: (month: Month) => void;
  onDay: (day: string) => void;
}) {
  return (
    <>
      <div className="flex items-center gap-1.5 text-base tabular-nums" aria-live="polite">
        <span className="flex h-[26px] flex-1 items-center rounded-md border border-border px-2">
          {days.from}
        </span>
        <span aria-hidden className="text-muted-foreground">
          –
        </span>
        <span className="flex h-[26px] flex-1 items-center rounded-md border border-border px-2">
          {days.to}
        </span>
      </div>
      <div className="flex items-center justify-between text-base font-medium">
        <IconButton
          type="button"
          variant="ghost"
          tooltip="Previous month"
          className="size-6 [&_svg]:size-3.5"
          onClick={() => onMonth(shiftMonth(month, -1))}
        >
          <Previous aria-hidden />
        </IconButton>
        {monthLabel(month)}
        <IconButton
          type="button"
          variant="ghost"
          tooltip="Next month"
          className="size-6 [&_svg]:size-3.5"
          onClick={() => onMonth(shiftMonth(month, 1))}
        >
          <Next aria-hidden />
        </IconButton>
      </div>
      <div
        role="group"
        aria-label={monthLabel(month)}
        className="grid grid-cols-7 gap-y-0.5 text-base"
      >
        {WEEKDAYS.map((weekday) => (
          <span
            key={weekday}
            aria-hidden
            className="flex h-7 items-center justify-center text-xs text-muted-foreground"
          >
            {weekday}
          </span>
        ))}
        {monthGrid(month).map((day, at) => {
          if (!day) return <span key={`blank-${at}`} aria-hidden />;
          const end = day === days.from || day === days.to;
          const inside = day > days.from && day < days.to;
          return (
            <Button
              size="default"
              key={day}
              type="button"
              variant="ghost"
              aria-label={dayLabel(day)}
              aria-pressed={end || inside}
              className={cn(
                "h-7 rounded-md px-0 text-base font-normal tabular-nums",
                inside && "bg-accent-soft",
                end &&
                  "bg-foreground font-medium text-background hover:bg-foreground hover:text-background",
              )}
              onClick={() => onDay(day)}
            >
              {Number(day.slice(8))}
            </Button>
          );
        })}
      </div>
    </>
  );
}

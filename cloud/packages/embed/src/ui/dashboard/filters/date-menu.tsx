"use client";

import { useState } from "react";
import {
  RiArrowLeftSLine as Previous,
  RiArrowRightSLine as Next,
  RiZoomInLine as ZoomIn,
  RiZoomOutLine as ZoomOut,
} from "@remixicon/react";
import { Button, IconButton } from "../../button";
import {
  DATE_PRESETS,
  dateRangeDays,
  lastQuarter,
  type DatePreset,
  type DateRange,
} from "../lib/tile-query";
import { cn } from "../../utils";
import {
  WEEKDAYS,
  dayLabel,
  monthGrid,
  monthLabel,
  monthOf,
  shiftMonth,
  type Month,
} from "./calendar";
import { moveThroughList } from "./list-keys";
import { MenuFoot, MenuItem, Trailing } from "./menu";

type Choice = DatePreset | "last-quarter" | "custom";
/** How the range moves: earlier or later by its length, longer or shorter around its middle. */
export type DateShift = "earlier" | "later" | "out" | "in";
type Days = { from: string; to: string };

/** The board's presets. "Last quarter" has no document preset, so it applies as its days. */
function presets(now: Date): { id: Choice; label: string; hint?: string }[] {
  const quarter = Math.floor(now.getUTCMonth() / 3) + 1;
  return [
    { id: "today", label: DATE_PRESETS["today"] },
    { id: "last-7-days", label: DATE_PRESETS["last-7-days"] },
    { id: "last-30-days", label: DATE_PRESETS["last-30-days"] },
    { id: "quarter-to-date", label: DATE_PRESETS["quarter-to-date"], hint: `Q${quarter}` },
    { id: "last-quarter", label: "Last quarter", hint: `Q${quarter === 1 ? 4 : quarter - 1}` },
    { id: "year-to-date", label: DATE_PRESETS["year-to-date"] },
    { id: "custom", label: "Custom" },
  ];
}

function daysOf(choice: Choice, custom: Days, now: Date): Days {
  if (choice === "custom") return custom;
  if (choice === "last-quarter") return lastQuarter(now);
  return dateRangeDays({ preset: choice }, now);
}

function initialChoice(value: DateRange | null, now: Date): { choice: Choice; days: Days } {
  if (!value)
    return { choice: "last-30-days", days: daysOf("last-30-days", lastQuarter(now), now) };
  const days = dateRangeDays(value, now);
  if ("preset" in value && presets(now).some((preset) => preset.id === value.preset))
    return { choice: value.preset, days };
  const last = lastQuarter(now);
  if (days.from === last.from && days.to === last.to) return { choice: "last-quarter", days };
  return { choice: "custom", days };
}

/**
 * The date chip's menu (design "Filters", date range): presets, a calendar to
 * build a custom range (first click starts it, the second ends it), and
 * Apply. Unlike other filters, dates apply only on Apply; moving a range
 * already set (earlier, later, longer, shorter) applies at once.
 */
export function DateMenu({
  value,
  now,
  onApply,
  onShift,
}: {
  value: DateRange | null;
  now: Date;
  onApply: (range: DateRange) => void;
  /** Moves the applied range; offered only once there is one. */
  onShift?: (move: DateShift) => void;
}) {
  const [initial] = useState(() => initialChoice(value, now));
  const [choice, setChoice] = useState<Choice>(initial.choice);
  const [custom, setCustom] = useState<Days>(initial.days);
  const [anchor, setAnchor] = useState<string | null>(null);
  const [month, setMonth] = useState<Month>(() => monthOf(initial.days.to));
  const days = daysOf(choice, custom, now);

  function pickDay(day: string) {
    setChoice("custom");
    if (anchor === null) {
      setAnchor(day);
      setCustom({ from: day, to: day });
    } else {
      setAnchor(null);
      setCustom(anchor <= day ? { from: anchor, to: day } : { from: day, to: anchor });
    }
  }

  function apply() {
    if (choice === "custom") onApply(days);
    else if (choice === "last-quarter") onApply(lastQuarter(now));
    else onApply({ preset: choice });
  }

  return (
    <div>
      <div className="flex">
        <div
          role="listbox"
          aria-label="Presets"
          className="w-40 shrink-0 border-r border-border p-1.5"
          onKeyDown={moveThroughList}
        >
          {presets(now).map((preset) => (
            <MenuItem
              key={preset.id}
              role="option"
              aria-selected={preset.id === choice}
              autoFocus={preset.id === choice}
              className={cn(preset.id === choice && "bg-muted font-medium")}
              onClick={() => {
                setChoice(preset.id);
                setAnchor(null);
                if (preset.id !== "custom") setMonth(monthOf(daysOf(preset.id, custom, now).to));
              }}
            >
              {preset.label}
              {preset.hint ? <Trailing>{preset.hint}</Trailing> : null}
            </MenuItem>
          ))}
        </div>
        <div className="flex flex-1 flex-col gap-2.5 px-3.5 py-3">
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
              onClick={() => setMonth(shiftMonth(month, -1))}
            >
              <Previous aria-hidden />
            </IconButton>
            {monthLabel(month)}
            <IconButton
              type="button"
              variant="ghost"
              tooltip="Next month"
              className="size-6 [&_svg]:size-3.5"
              onClick={() => setMonth(shiftMonth(month, 1))}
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
                  onClick={() => pickDay(day)}
                >
                  {Number(day.slice(8))}
                </Button>
              );
            })}
          </div>
        </div>
      </div>
      <MenuFoot>
        {value && onShift ? (
          <div role="group" aria-label="Move the date range" className="flex items-center">
            {(
              [
                ["earlier", "Earlier", Previous],
                ["later", "Later", Next],
                ["out", "Longer range", ZoomOut],
                ["in", "Shorter range", ZoomIn],
              ] as const
            ).map(([move, label, Icon]) => (
              <IconButton
                key={move}
                type="button"
                variant="ghost"
                tooltip={label}
                className="size-6 text-muted-foreground [&_svg]:size-3.5"
                onClick={() => onShift(move)}
              >
                <Icon aria-hidden />
              </IconButton>
            ))}
          </div>
        ) : (
          <span>Dates apply on Apply</span>
        )}
        <Button type="button" size="sm" className="ml-auto h-[26px] px-3 text-base" onClick={apply}>
          Apply
        </Button>
      </MenuFoot>
    </div>
  );
}

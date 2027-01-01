"use client";

import { useId, useRef, useState } from "react";
import { RiCalendarLine as Calendar } from "@remixicon/react";
import { parseProtocolRelativeDateRange } from "@hypequery/protocol";
import { Button } from "../../button";
import { Input } from "../../input";
import { Popover, PopoverAnchor, PopoverContent } from "../../popover";
import { cn } from "../../utils";
import {
  RELATIVE_DATE_PRESETS,
  RELATIVE_DATE_UNITS,
  relativeDateLabel,
  relativeRangeDays,
  tileDateRangeLabel,
  type DateChip,
  type RelativeDateUnit,
  type TileDateRange,
} from "../lib/tile-dates";
import { ChipPart, ChipShell, RemovePart } from "../filters/chip";
import { DayCalendar } from "../filters/day-calendar";
import { moveThroughList } from "../filters/list-keys";
import { MenuFoot, MenuItem } from "../filters/menu";
import { useDayRange } from "../filters/use-day-range";
import { Segmented } from "./option-controls";

/**
 * A date condition in a tile's own filters: "Created is Last 90
 * days", or fixed days. Every part opens the date menu, as the dashboard's
 * date chip does; without a range yet it's incomplete and filters nothing.
 */
export function DateConditionChip({
  chip,
  label,
  relative,
  timezone,
  open,
  onOpen,
  onChange,
  onRemove,
}: {
  chip: DateChip;
  /** The filter's label, e.g. "Created". */
  label: string;
  /** The filter takes a relative range (a time axis of the dataset); else fixed days only. */
  relative: boolean;
  /** The tile's timezone, which a relative range resolves in; UTC when absent. */
  timezone: string | null | undefined;
  open: boolean;
  onOpen: (open: boolean) => void;
  onChange: (chip: DateChip) => void;
  onRemove: () => void;
}) {
  const opener = useRef<HTMLButtonElement | null>(null);
  const valuePart = useRef<HTMLButtonElement>(null);
  const value = chip.date ? tileDateRangeLabel(chip.date) : "Pick dates";
  const show = (event: { currentTarget: HTMLButtonElement }) => {
    opener.current = event.currentTarget;
    onOpen(!open);
  };
  return (
    <Popover open={open} onOpenChange={(next) => (next ? null : onOpen(false))}>
      <PopoverAnchor asChild>
        <ChipShell label={label} incomplete={!chip.date} onRemove={onRemove}>
          <ChipPart kind="field" aria-label={`${label} filter: field ${label}`} onClick={show}>
            <Calendar aria-hidden />
            {label}
          </ChipPart>
          <ChipPart kind="condition" aria-label={`${label} filter: condition is`} onClick={show}>
            is
          </ChipPart>
          <ChipPart
            ref={valuePart}
            kind="value"
            aria-label={`${label} filter: value ${value}`}
            open={open}
            className={chip.date ? undefined : "font-normal text-muted-foreground"}
            onClick={show}
          >
            <span className="truncate">{value}</span>
          </ChipPart>
          <RemovePart label={label} onRemove={onRemove} />
        </ChipShell>
      </PopoverAnchor>
      <PopoverContent
        align="start"
        aria-label={`${label} dates`}
        className="w-[440px] max-w-[calc(100vw-2rem)] overflow-hidden rounded-lg p-0"
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          (opener.current?.isConnected ? opener.current : valuePart.current)?.focus();
          opener.current = null;
        }}
      >
        <DateConditionMenu
          value={chip.date}
          relative={relative}
          timezone={timezone}
          onApply={(date) => {
            onChange({ ...chip, date });
            onOpen(false);
          }}
        />
      </PopoverContent>
    </Popover>
  );
}

/** What the menu has picked: an offered relative range, "Last N …", or fixed days. */
type Choice = string | typeof LAST_N | typeof FIXED;
const LAST_N = "__last-n";
const FIXED = "__fixed";

const UNIT_OPTIONS = RELATIVE_DATE_UNITS.map((unit) => ({ value: unit, label: `${unit}s` }));

/** The "Last N" a stored range is, when it isn't one of the offered ones. */
function lastN(value: string): { count: number; unit: RelativeDateUnit } | null {
  const range = parseProtocolRelativeDateRange(value);
  return range?.kind === "last" && range.count > 1
    ? { count: range.count, unit: range.unit }
    : null;
}

function initialChoice(value: TileDateRange | null, relative: boolean): Choice {
  if (!relative || (value && !("relative" in value))) return FIXED;
  if (!value) return "last 30 days";
  if (RELATIVE_DATE_PRESETS.includes(value.relative)) return value.relative;
  return lastN(value.relative) ? LAST_N : value.relative;
}

/**
 * The date condition's menu: relative ranges, which roll forward with the
 * calendar (Core resolves them when the tile runs), "Last N" days, weeks,
 * months, quarters or years, or fixed days picked on a calendar. Each shows
 * the days it covers today. Applies on Apply, as the dashboard's date menu does.
 */
export function DateConditionMenu({
  value,
  relative,
  timezone,
  onApply,
  now: nowProp,
}: {
  value: TileDateRange | null;
  relative: boolean;
  timezone: string | null | undefined;
  onApply: (range: TileDateRange) => void;
  /** Today's instant, for the days a relative range covers; the clock by default. */
  now?: Date;
}) {
  const id = useId();
  const [now] = useState(() => nowProp ?? new Date());
  const [choice, setChoice] = useState<Choice>(() => initialChoice(value, relative));
  const stored = value && "relative" in value ? lastN(value.relative) : null;
  const [count, setCount] = useState(String(stored?.count ?? 14));
  const [unit, setUnit] = useState<RelativeDateUnit>(stored?.unit ?? "day");
  const relativeNow = (range: string) =>
    relativeRangeDays(range, now, timezone) ?? { from: "", to: "" };
  const fixed = useDayRange(() => (value && "from" in value ? value : relativeNow("last 30 days")));

  // The choices listed: the offered ranges, and a stored one they don't hold.
  const extra =
    relative &&
    value &&
    "relative" in value &&
    !RELATIVE_DATE_PRESETS.includes(value.relative) &&
    !lastN(value.relative)
      ? [value.relative]
      : [];
  const choices = relative ? [...RELATIVE_DATE_PRESETS, ...extra, LAST_N, FIXED] : [];
  const n = Number(count);
  const countValid = Number.isInteger(n) && n >= 1 && n <= 9999 && /^[1-9]\d*$/.test(count);
  const picked: TileDateRange | null =
    choice === FIXED
      ? fixed.days
      : choice === LAST_N
        ? countValid
          ? { relative: n === 1 ? `last ${unit}` : `last ${n} ${unit}s` }
          : null
        : { relative: choice };
  const covers =
    picked && "relative" in picked ? relativeRangeDays(picked.relative, now, timezone) : null;

  const choiceLabel = (item: Choice) =>
    item === LAST_N ? "Last N…" : item === FIXED ? "Fixed dates" : relativeDateLabel(item);

  return (
    <div>
      <div className="flex">
        {choices.length ? (
          <div
            role="listbox"
            aria-label="Date ranges"
            className="max-h-[360px] w-40 shrink-0 overflow-y-auto border-r border-border p-1.5"
            onKeyDown={moveThroughList}
          >
            {choices.map((item) => (
              <MenuItem
                key={item}
                role="option"
                aria-selected={item === choice}
                autoFocus={item === choice}
                className={cn(
                  item === choice && "bg-muted font-medium",
                  item === LAST_N && "mt-1.5",
                )}
                onClick={() => {
                  setChoice(item);
                  fixed.showMonthOf(fixed.days.to);
                }}
              >
                {choiceLabel(item)}
              </MenuItem>
            ))}
          </div>
        ) : null}
        <div className="flex min-w-0 flex-1 flex-col gap-2.5 px-3.5 py-3">
          {choice === LAST_N ? (
            <div className="space-y-2">
              <label htmlFor={`${id}-count`} className="block text-base font-medium">
                Number of periods
              </label>
              <Input
                id={`${id}-count`}
                inputMode="numeric"
                className="h-8 text-base"
                value={count}
                aria-invalid={countValid ? undefined : true}
                onChange={(event) => setCount(event.target.value.trim())}
              />
              <Segmented
                label="Period"
                value={unit}
                options={UNIT_OPTIONS}
                onChange={(next) => setUnit(next ?? unit)}
              />
              {countValid ? null : (
                <p className="text-xs text-destructive">Enter a whole number from 1 to 9999.</p>
              )}
            </div>
          ) : null}
          {choice === FIXED ? (
            <DayCalendar
              days={fixed.days}
              month={fixed.month}
              onMonth={fixed.setMonth}
              onDay={fixed.pick}
            />
          ) : covers ? (
            <div className="space-y-1.5 text-base" aria-live="polite">
              <p className="tabular-nums">
                <span className="text-muted-foreground">Today: </span>
                {covers.from === covers.to ? covers.from : `${covers.from} – ${covers.to}`}
              </p>
              <p className="text-xs text-muted-foreground">
                Rolls forward each day, in {timezone ?? "UTC"}.
                {picked && "relative" in picked && /^last /.test(picked.relative)
                  ? " Whole periods before the current one."
                  : null}
              </p>
            </div>
          ) : null}
        </div>
      </div>
      <MenuFoot>
        <span>Dates apply on Apply</span>
        <Button
          type="button"
          size="sm"
          className="ml-auto h-[26px] px-3 text-base"
          disabled={!picked}
          title={picked ? undefined : "Pick a range first."}
          onClick={() => picked && onApply(picked)}
        >
          Apply
        </Button>
      </MenuFoot>
    </div>
  );
}

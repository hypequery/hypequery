"use client";

import { useRef } from "react";
import { RiCalendarLine as Calendar } from "@remixicon/react";
import { Popover, PopoverAnchor, PopoverContent } from "../../popover";
import { dateRangeLabel, type DateRange } from "../lib/tile-query";
import { ChipPart, ChipShell, RemovePart } from "./chip";
import { DateMenu, type DateShift } from "./date-menu";

/**
 * The date range as a chip; every part opens the date menu. Without a range
 * yet (just picked from the field menu) it's incomplete: dashed, all time.
 */
export function DateChip({
  value,
  now,
  open,
  onOpen,
  onApply,
  onShift,
  onRemove,
}: {
  value: DateRange | null;
  now: Date;
  open: boolean;
  onOpen: (open: boolean) => void;
  onApply: (range: DateRange) => void;
  /** Moves the range, keeping the menu open. */
  onShift?: (move: DateShift) => void;
  onRemove: () => void;
}) {
  const opener = useRef<HTMLButtonElement | null>(null);
  const valuePart = useRef<HTMLButtonElement>(null);
  const label = value ? dateRangeLabel(value) : "Pick a range";
  const show = (event: { currentTarget: HTMLButtonElement }) => {
    opener.current = event.currentTarget;
    onOpen(!open);
  };
  return (
    <Popover open={open} onOpenChange={(next) => (next ? null : onOpen(false))}>
      <PopoverAnchor asChild>
        <ChipShell label="Date" incomplete={!value} onRemove={onRemove}>
          <ChipPart kind="field" aria-label="Date filter: field Date" onClick={show}>
            <Calendar aria-hidden />
            Date
          </ChipPart>
          <ChipPart kind="condition" aria-label="Date filter: condition is" onClick={show}>
            is
          </ChipPart>
          <ChipPart
            ref={valuePart}
            kind="value"
            aria-label={`Date filter: value ${label}`}
            open={open}
            className={value ? undefined : "font-normal text-muted-foreground"}
            onClick={show}
          >
            <span className="truncate">{label}</span>
          </ChipPart>
          <RemovePart label="Date" onRemove={onRemove} />
        </ChipShell>
      </PopoverAnchor>
      <PopoverContent
        align="start"
        aria-label="Date range"
        className="w-[440px] max-w-[calc(100vw-2rem)] overflow-hidden rounded-lg p-0"
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          (opener.current?.isConnected ? opener.current : valuePart.current)?.focus();
          opener.current = null;
        }}
      >
        <DateMenu
          // A moved range starts the menu afresh from it.
          key={label}
          value={value}
          now={now}
          onApply={(range) => {
            onApply(range);
            onOpen(false);
          }}
          {...(onShift ? { onShift } : {})}
        />
      </PopoverContent>
    </Popover>
  );
}

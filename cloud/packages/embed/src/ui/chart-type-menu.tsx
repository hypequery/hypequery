"use client";
import { useState } from "react";
import { RiArrowDownSLine as Chevron, RiCheckLine as Check } from "@remixicon/react";
import type { ChartType } from "../protocol";
import { CHART_TYPE_META } from "./charts";
import { Button } from "./button";
import { Popover, PopoverContent, PopoverTrigger } from "./popover";
import { cn } from "./utils";

/**
 * Picks how a result is drawn: an icon button with the chart types in a
 * popover (`viewsFor` lists them). The answer card switches its own view;
 * a dashboard tile saves the choice. Each names the button and list itself.
 */
export function ChartTypeMenu({
  views,
  view,
  onChange,
  label = (name) => `View: ${name}`,
  listLabel = "Show as",
  title,
  disabled,
  open: controlledOpen,
  onOpenChange,
  className,
}: {
  readonly views: readonly ChartType[];
  readonly view: ChartType;
  readonly onChange: (view: ChartType) => void;
  /** The button's accessible name, from the current type's label. */
  readonly label?: (name: string) => string;
  /** The list's accessible name. */
  readonly listLabel?: string;
  readonly title?: string;
  readonly disabled?: boolean;
  /** Controlled open state, e.g. to keep a tile's controls showing while it is open. */
  readonly open?: boolean;
  readonly onOpenChange?: (open: boolean) => void;
  readonly className?: string;
}) {
  const [ownOpen, setOwnOpen] = useState(false);
  const open = controlledOpen ?? ownOpen;
  const setOpen = (next: boolean) => {
    setOwnOpen(next);
    onOpenChange?.(next);
  };
  const Current = CHART_TYPE_META[view].icon;
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={disabled}
          title={title}
          className={cn("h-7 gap-0.5 px-1.5 text-muted-foreground [&_svg]:size-3.5", className)}
          aria-label={label(CHART_TYPE_META[view].label)}
        >
          <Current aria-hidden />
          <Chevron aria-hidden />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-40 rounded-lg p-1">
        <ul role="listbox" aria-label={listLabel}>
          {views.map((option) => {
            const { label: name, icon: Icon } = CHART_TYPE_META[option];
            return (
              <li key={option}>
                <button
                  type="button"
                  role="option"
                  aria-selected={option === view}
                  className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-base outline-none hover:bg-accent-soft focus-visible:bg-accent-soft"
                  onClick={() => {
                    setOpen(false);
                    onChange(option);
                  }}
                >
                  <Icon aria-hidden className="size-3.5 text-muted-foreground" />
                  <span className="flex-1">{name}</span>
                  {option === view ? <Check aria-hidden className="size-3.5" /> : null}
                </button>
              </li>
            );
          })}
        </ul>
      </PopoverContent>
    </Popover>
  );
}

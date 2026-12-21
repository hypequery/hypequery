"use client";

import { useState, type ReactElement } from "react";
import {
  RiBarChartBoxLine as Chart,
  RiFilter3Line as Funnel,
  RiRepeatLine as Retention,
} from "@remixicon/react";
import { ActionMenu, ActionMenuItem } from "../../action-menu";
import { Popover, PopoverContent, PopoverTrigger } from "../../popover";
import type { EventKind } from "../lib/event-tile-draft";

export type TileKind = "chart" | EventKind;

const KINDS: readonly {
  readonly kind: TileKind;
  readonly label: string;
  readonly icon: typeof Chart;
}[] = [
  { kind: "chart", label: "Chart", icon: Chart },
  { kind: "funnel", label: "Funnel", icon: Funnel },
  { kind: "retention", label: "Retention", icon: Retention },
];

/**
 * "Add tile" on a dashboard with an event dataset: a chart, or a
 * funnel or retention tile. The trigger is the Add tile button itself.
 */
export function TileKindMenu({
  children,
  eventsDisabledReason,
  onPick,
}: {
  children: ReactElement;
  /** Why funnels and retention can't be added now, e.g. the dashboard has the most it may. */
  eventsDisabledReason?: string | null;
  onPick: (kind: TileKind) => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>{children}</PopoverTrigger>
      <PopoverContent align="end" className="w-48 rounded-lg p-1">
        <ActionMenu label="Tile kind">
          {KINDS.map(({ kind, label, icon: Icon }) => {
            const disabled = kind !== "chart" && Boolean(eventsDisabledReason);
            return (
              <ActionMenuItem
                key={kind}
                disabled={disabled}
                onSelect={() => {
                  setOpen(false);
                  onPick(kind);
                }}
              >
                <Icon aria-hidden />
                <span className="min-w-0">
                  <span className="block">{label}</span>
                  {disabled ? (
                    <span className="block text-xs text-muted-foreground">
                      {eventsDisabledReason}
                    </span>
                  ) : null}
                </span>
              </ActionMenuItem>
            );
          })}
        </ActionMenu>
      </PopoverContent>
    </Popover>
  );
}

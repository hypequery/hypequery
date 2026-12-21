"use client";

import { CHART_TYPE_META } from "../../index";
import { IconButton } from "../../button";
import { cn } from "../../utils";
import type { ChartType } from "./tile-draft";

export { CHART_TYPE_META };

/** A chart type's icon, decorative: name the control that holds it. */
export function ChartTypeIcon({ type, className }: { type: ChartType; className?: string }) {
  const { icon: Glyph } = CHART_TYPE_META[type];
  return <Glyph aria-hidden className={className} />;
}

/**
 * The chart types the chart rules keep for the query (from `chartChoices`),
 * as icons named by their tooltips; the current one is pressed.
 */
export function ChartTypePicker({
  choices,
  current,
  onPick,
  className,
}: {
  choices: readonly ChartType[];
  current: ChartType | null;
  onPick: (type: ChartType) => void;
  className?: string;
}) {
  return (
    <div role="group" aria-label="Chart type" className={cn("flex flex-wrap gap-0.5", className)}>
      {choices.length === 0 ? (
        <span className="py-1 text-base text-muted-foreground">Pick a field first</span>
      ) : null}
      {choices.map((type) => (
        <IconButton
          key={type}
          type="button"
          variant="ghost"
          tooltip={CHART_TYPE_META[type].label}
          aria-pressed={type === current}
          className={cn(
            "size-7 text-muted-foreground",
            type === current && "bg-accent-soft text-foreground",
          )}
          onClick={() => onPick(type)}
        >
          <ChartTypeIcon type={type} />
        </IconButton>
      ))}
    </div>
  );
}

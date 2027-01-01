"use client";
import type { ReactNode } from "react";
import { formatLabel } from "../../format";
import type { ChartDisplay } from "../../protocol";
import { cn } from "../utils";

/** Around every chart: its legend where the chart puts it, and its axis titles. */

export const seriesColor = (index: number) => `var(--chart-${(index % 8) + 1})`;
/** A series' colour: pinned by name, or the palette's in order. */
export const colorOf = (display: ChartDisplay | undefined, name: string, index: number) =>
  display?.colors?.[name] ?? seriesColor(index);

export function Legend({
  items,
  position = "bottom",
  centered = false,
}: {
  readonly items: readonly {
    readonly key: string;
    readonly name: string;
    readonly color: string;
    /** A dashed line's dashes, e.g. an earlier period's: its swatch is a dashed line. */
    readonly dash?: string;
  }[];
  readonly position?: "top" | "bottom" | "right";
  /** On the right, level with the chart's middle rather than its top, e.g. beside a pie. */
  readonly centered?: boolean;
}) {
  return (
    <ul
      data-slot="chart-legend"
      className={cn(
        "flex text-xs text-muted-foreground",
        position === "right"
          ? "max-h-full w-32 shrink-0 flex-col gap-1 overflow-y-auto pl-2 [scrollbar-gutter:stable]"
          : // Its scrollbar's room kept, so wrapping never changes as it comes and goes.
            "max-h-10 flex-wrap gap-x-3 gap-y-0.5 overflow-y-auto [scrollbar-gutter:stable]",
        position === "right" && centered && "self-center",
        position === "top" && "mb-2",
        position === "bottom" && "mt-2",
      )}
    >
      {items.map((entry) => (
        <li key={entry.key} className="inline-flex min-w-0 items-center gap-1.5">
          {entry.dash ? (
            <svg
              aria-hidden
              data-slot="legend-dash"
              className="h-2 w-3.5 shrink-0"
              viewBox="0 0 14 8"
            >
              <line
                x1="0"
                y1="4"
                x2="14"
                y2="4"
                stroke={entry.color}
                strokeWidth="2"
                strokeDasharray={entry.dash}
              />
            </svg>
          ) : (
            <span
              aria-hidden
              className="size-2 shrink-0 rounded-[2px]"
              style={{ background: entry.color }}
            />
          )}
          <span className={cn("truncate", position === "right" ? "max-w-40" : "max-w-64")}>
            {formatLabel(entry.name)}
          </span>
        </li>
      ))}
    </ul>
  );
}

/** Where the legend goes: the chart's choice, or below when there is more than one series. */
export function legendPosition(display: ChartDisplay | undefined, count: number) {
  const legend = display?.legend ?? "auto";
  if (legend === "none") return null;
  if (legend === "auto") return count > 1 ? "bottom" : null;
  return legend;
}

/** A chart with its axis titles and legend placed around it. */
export function ChartFrame({
  display,
  legend,
  children,
  notes,
}: {
  readonly display: ChartDisplay | undefined;
  readonly legend: ReactNode;
  readonly children: ReactNode;
  readonly notes?: ReactNode;
}) {
  const position = legendPosition(display, 2);
  const yTitle = display?.yAxis?.show === false ? undefined : display?.yAxis?.title;
  const y2Title = display?.y2Axis?.show === false ? undefined : display?.y2Axis?.title;
  const xTitle = display?.xAxis?.show === false ? undefined : display?.xAxis?.title;
  const vertical = (text: string, side: "left" | "right") => (
    <div
      className="flex shrink-0 items-center justify-center text-xs text-muted-foreground"
      style={{
        writingMode: "vertical-rl",
        transform: side === "left" ? "rotate(180deg)" : undefined,
      }}
    >
      {text}
    </div>
  );
  return (
    <>
      {position === "top" ? legend : null}
      <div className="flex min-w-0">
        {yTitle ? vertical(yTitle, "left") : null}
        <div className="min-w-0 flex-1">
          {children}
          {xTitle ? (
            <div className="mt-1 text-center text-xs text-muted-foreground">{xTitle}</div>
          ) : null}
        </div>
        {y2Title ? vertical(y2Title, "right") : null}
        {position === "right" ? legend : null}
      </div>
      {position === "bottom" ? legend : null}
      {notes}
    </>
  );
}

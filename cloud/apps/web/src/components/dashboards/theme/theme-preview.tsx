import { CHART_SERIES } from "@/lib/dashboards/theme";
import { cn } from "@/lib/utils";

const series = Array.from({ length: CHART_SERIES }, (_, index) => `var(--chart-${index + 1})`);

/** A row of the eight series colours, from the enclosing theme scope. */
export function ThemeSwatches({ className }: { className?: string }) {
  return (
    <span aria-hidden="true" className={cn("flex items-center gap-1", className)}>
      {series.map((color) => (
        <span
          key={color}
          className="size-3 shrink-0 rounded-full"
          style={{ backgroundColor: color }}
        />
      ))}
    </span>
  );
}

const LINE_A = [40, 46, 44, 55, 60, 58, 70, 76, 84];
const LINE_B = [30, 28, 36, 34, 42, 38, 46, 44, 52];
const BARS = [72, 58, 84, 46, 64, 38, 54, 28];

function path(points: number[]) {
  return `M${points
    .map(
      (value, index) => `${((index / (points.length - 1)) * 100).toFixed(1)} ${48 - value * 0.5}`,
    )
    .join(" L")}`;
}

/** A small line and bar chart in the enclosing theme's colours. */
export function ThemePreview({ className }: { className?: string }) {
  return (
    <div
      aria-hidden="true"
      className={cn(
        "grid grid-cols-2 gap-2 rounded-lg border border-border bg-bg-alt p-2",
        className,
      )}
    >
      <div className="h-16 rounded-md bg-card p-1.5">
        <svg viewBox="0 0 100 48" preserveAspectRatio="none" className="size-full">
          {[LINE_B, LINE_A].map((points, index) => (
            <path
              key={index}
              d={path(points)}
              fill="none"
              stroke={series[1 - index]}
              strokeWidth={2}
              vectorEffect="non-scaling-stroke"
            />
          ))}
        </svg>
      </div>
      <div className="flex h-16 items-end gap-[3px] rounded-md bg-card p-1.5">
        {BARS.map((height, index) => (
          <div
            key={index}
            className="flex-1 rounded-t-[2px]"
            style={{ height: `${height}%`, backgroundColor: series[index] }}
          />
        ))}
      </div>
    </div>
  );
}

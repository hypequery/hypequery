"use client";
import { useLayoutEffect, useRef, useState } from "react";
import {
  Area,
  Bar,
  CartesianGrid,
  Cell,
  ComposedChart,
  LabelList,
  Line,
  ReferenceArea,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
  type TooltipContentProps,
} from "recharts";
import { formatAxis, formatLabel, formatPeriod, formatValue } from "../../format";
import type { ChartSpec } from "../../protocol";
import { cn } from "../utils";
import {
  cartesianLayout,
  drawsSeparately,
  legendItems,
  measureGroups,
  tailKey,
  type CartesianLayout,
  type Mark,
  type ValueAxis,
} from "./cartesian-layout";
import { chartSummary, formatOf, labelOf, type ChartData, type Series } from "./data";
import { ChartFrame, Legend, legendPosition } from "./frame";
import type { ChartViewProps } from "./view";

/**
 * Line, area, bar, stacked bar and combo charts, drawn with Recharts'
 * ComposedChart so bars, lines and areas mix. What to draw comes from
 * `cartesianLayout`; this file only draws it, with the chart's display
 * options, and handles drag-to-zoom and click-to-select.
 */

/** Each chart of several, when measures don't share a scale, relative to a normal one. */
const SMALL = 150 / 220;
/** Bar rows in a horizontal chart; long or many labels read better across. */
const BAR_ROW = 26;
/** Characters of a category label before it's cut short with "…". */
const MAX_LABEL = 22;
/** Axis labels: small, in the muted text colour (4.5:1 or better in both themes). */
/** Axis labels take the theme's smallest size, as a class, so no chart names pixels. */
const TICK = { className: "text-xs" };
/** `text-xs` (type-scale.css), the size every tick is drawn at. */
const TICK_FONT_PX = 12;

let measuring: OffscreenCanvasRenderingContext2D | null | undefined;
/**
 * How wide a tick label draws, in pixels, in the page's own font, so an axis
 * is as wide as its longest label ("£600m") and never clips it. Without a
 * canvas (tests, the server) it allows a generous 7.5px a character.
 */
function tickWidth(text: string): number {
  if (measuring === undefined) {
    try {
      measuring =
        typeof OffscreenCanvas === "function" && typeof document !== "undefined"
          ? new OffscreenCanvas(1, 1).getContext("2d")
          : null;
    } catch {
      measuring = null;
    }
  }
  if (!measuring || typeof getComputedStyle !== "function") return Math.ceil(text.length * 7.5);
  measuring.font = `${TICK_FONT_PX}px ${getComputedStyle(document.body).fontFamily || "sans-serif"}`;
  return Math.ceil(measuring.measureText(text).width);
}
const DASHES = { solid: undefined, dashed: "5 4", dotted: "1 3" } as const;
const CURVES = { smooth: "monotone", straight: "linear", step: "stepAfter" } as const;

export function CartesianView(props: ChartViewProps) {
  const { spec, rows, height } = props;
  // Measures on different scales: one small chart each, so none is squashed.
  if (drawsSeparately(spec, rows))
    return (
      <div className="space-y-4">
        {measureGroups(spec).map((group) => (
          <div key={group[0]}>
            <div className="mb-1 text-base text-muted-foreground">{labelOf(spec, group[0]!)}</div>
            <Plot
              {...props}
              // One measure each, with its earlier periods; its own axes, so none is squashed.
              spec={{ ...spec, y: group, layout: "overlay" }}
              height={Math.round(height * SMALL)}
            />
          </div>
        ))}
      </div>
    );
  return <Plot {...props} />;
}

function ChartTooltip({
  active,
  payload,
  label,
  spec,
  series,
  xLabel,
  partialAt,
}: TooltipContentProps<number, string> & {
  readonly spec: ChartSpec;
  readonly series: readonly Series[];
  readonly xLabel: (value: unknown) => string;
  readonly partialAt: string | null;
}) {
  if (!active || !payload?.length) return null;
  const entries = payload.filter((entry) => !String(entry.dataKey).endsWith("~partial"));
  return (
    <div className="min-w-32 rounded-md border border-border bg-popover px-2 py-1.5 text-xs text-popover-foreground shadow-md">
      <div className="mb-1 font-medium">
        {xLabel(label)}
        {label === partialAt ? <span className="text-muted-foreground"> · so far</span> : null}
      </div>
      <ul className="space-y-0.5">
        {entries.map((entry) => {
          const item = series.find((candidate) => candidate.key === entry.dataKey);
          const point = entry.payload as Record<string, unknown> | undefined;
          // Stacked to 100%, the drawn value is a share; the tooltip shows the value itself.
          const raw = item && point ? point[item.key] : entry.value;
          return (
            <li key={String(entry.dataKey)} className="flex items-center gap-2">
              <span
                aria-hidden
                className="size-2 shrink-0 rounded-[2px]"
                style={{ background: entry.color }}
              />
              <span className="min-w-0 flex-1 truncate text-muted-foreground">
                {formatLabel(entry.name)}
              </span>
              <span className="tabular-nums">
                {formatValue(raw, item ? formatOf(spec, item.measure) : spec.format)}
              </span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/** Drag across the points to pick a run of them; reports the first and last, in order. */
function useDragRange(
  layout: CartesianLayout,
  onRange: ((from: string, to: string) => void) | null,
) {
  const [drag, setDrag] = useState<{ from: number; to: number } | null>(null);
  const indexOf = (state: unknown) => {
    const index = Number((state as { activeTooltipIndex?: unknown } | null)?.activeTooltipIndex);
    return Number.isInteger(index) && index >= 0 && index < layout.points.length ? index : null;
  };
  const span =
    drag && drag.from !== drag.to
      ? [Math.min(drag.from, drag.to), Math.max(drag.from, drag.to)]
      : null;
  const handlers = onRange
    ? {
        onMouseDown: (state: unknown) => {
          const index = indexOf(state);
          if (index !== null) setDrag({ from: index, to: index });
        },
        onMouseMove: (state: unknown) => {
          const index = indexOf(state);
          if (drag && index !== null && index !== drag.to) setDrag({ ...drag, to: index });
        },
        onMouseUp: () => {
          if (span) onRange(layout.points[span[0]!]!.x, layout.points[span[1]!]!.x);
          setDrag(null);
        },
        onMouseLeave: () => setDrag(null),
      }
    : {};
  return {
    handlers,
    indexOf,
    selection: span ? { x1: layout.points[span[0]!]!.x, x2: layout.points[span[1]!]!.x } : null,
  };
}

function Plot({ spec, rows, title, grain, height: plotHeight, onZoom, onSelect }: ChartViewProps) {
  const display = spec.display;
  const layout = cartesianLayout(spec, rows, grain);
  const { data, marks, points, across, stack, partialAt, time } = layout;
  const series = marks.map((mark) => mark.series);
  const stacked = stack !== "none";
  const xLabel = (value: unknown) => (time ? formatPeriod(value, grain) : formatLabel(value));
  const zoomable = Boolean(onZoom) && time && !across && points.length > 2;
  const selectable = Boolean(onSelect) && !time && layout.x !== "period";
  const range = useDragRange(layout, zoomable ? onZoom! : null);
  const hasLines = marks.some((mark) => mark.kind !== "bar");
  // The width the chart has, to tell when its periods need more and it scrolls instead.
  const frame = useRef<HTMLDivElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const [frameWidth, setFrameWidth] = useState(0);
  useLayoutEffect(() => {
    const element = frame.current;
    if (!element || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(([entry]) => setFrameWidth(entry?.contentRect.width ?? 0));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  // Draw in once, unless the reader prefers less motion.
  const animate =
    typeof window === "undefined" ||
    !window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
  const motion = {
    isAnimationActive: animate,
    animationDuration: 450,
    animationEasing: "ease-out" as const,
  };

  const valueAxisProps = (axis: ValueAxis) => ({
    tickLine: false,
    axisLine: false,
    tick: TICK,
    tickFormatter: (value: unknown) => formatAxis(value, axis.format),
    allowDataOverflow: true,
    ...(layout.log
      ? { scale: "log" as const, domain: ["auto", "auto"] as [string, string] }
      : { ticks: [...axis.ticks], domain: [...axis.domain] as [number, number] }),
  });
  // The longest label plus the tick's gap to the plot and a little air on the outer edge.
  const valueWidth = (axis: ValueAxis) =>
    Math.max(28, ...axis.ticks.map((tick) => tickWidth(formatAxis(tick, axis.format)) + 16));
  const categoryAxisProps = {
    dataKey: "x",
    tickLine: false,
    axisLine: false,
    tick: TICK,
    // Long names end in "…" rather than run into the bars; the tooltip has them whole.
    tickFormatter: (value: unknown) => {
      const label = xLabel(value);
      return across && label.length > MAX_LABEL ? `${label.slice(0, MAX_LABEL - 1)}…` : label;
    },
  };
  const categoryWidth = Math.max(
    48,
    ...points.map((point) => {
      const label = formatLabel(point.x);
      return tickWidth(label.length > MAX_LABEL ? `${label.slice(0, MAX_LABEL - 1)}…` : label) + 14;
    }),
  );
  const grid = display?.grid ?? (across ? "vertical" : "horizontal");
  const hideCategories = display?.xAxis?.show === false;
  const hideValues = display?.yAxis?.show === false;

  const curve = CURVES[display?.curve ?? "smooth"];
  const lineWidth = display?.lineWidth ?? 2;
  const dash = DASHES[display?.lineStyle ?? "solid"];
  const markers = display?.markers ?? "auto";
  const dots = markers === "on" || (markers === "auto" && points.length <= 24);
  const axisId = (mark: Mark) => (across ? {} : { yAxisId: mark.axis });
  const labels = (mark: Mark) =>
    display?.dataLabels ? (
      <LabelList
        dataKey={mark.series.key}
        position={mark.kind === "bar" ? (stacked ? "center" : across ? "right" : "top") : "top"}
        className="fill-foreground text-xs"
        formatter={(value: unknown) =>
          value === null || value === undefined
            ? ""
            : formatAxis(value, formatOf(spec, mark.series.measure))
        }
      />
    ) : null;

  const drawMark = (mark: Mark) => {
    const { key, name } = mark.series;
    // An earlier period stands beside the stack, not on it.
    const stackId = stacked && !mark.dash ? { stackId: mark.axis } : {};
    if (mark.kind === "bar" && mark.dash)
      return (
        <Bar
          key={key}
          {...axisId(mark)}
          dataKey={key}
          name={name}
          fill={mark.color}
          fillOpacity={0.3}
          stroke={mark.color}
          strokeDasharray={mark.dash}
          radius={across ? [0, 3, 3, 0] : [3, 3, 0, 0]}
          maxBarSize={across ? 18 : 48}
          {...motion}
        >
          {labels(mark)}
        </Bar>
      );
    if (mark.kind === "bar")
      return (
        <Bar
          key={key}
          {...axisId(mark)}
          dataKey={key}
          name={name}
          fill={mark.color}
          radius={stacked ? 0 : across ? [0, 3, 3, 0] : [3, 3, 0, 0]}
          maxBarSize={across ? 18 : 48}
          activeBar={{ style: { filter: "brightness(0.85)" } }}
          {...stackId}
          {...motion}
        >
          {partialAt
            ? points.map((point) => (
                <Cell key={point.x} fillOpacity={point.x === partialAt ? 0.45 : 1} />
              ))
            : null}
          {labels(mark)}
        </Bar>
      );
    // An earlier period is dashed in its measure's colour, with no points of its own.
    const dashed = mark.dash ?? dash;
    const stroke = {
      type: curve,
      dataKey: key,
      name,
      stroke: mark.color,
      strokeWidth: lineWidth,
      ...(dashed ? { strokeDasharray: dashed } : {}),
      dot: dots && !mark.dash ? { r: 2.5, strokeWidth: 0, fill: mark.color } : (false as const),
    };
    return mark.kind === "area" ? (
      <Area
        key={key}
        {...axisId(mark)}
        {...stroke}
        fill={mark.color}
        fillOpacity={stacked ? 0.35 : 0.15}
        {...stackId}
        {...motion}
      >
        {labels(mark)}
      </Area>
    ) : (
      <Line
        key={key}
        {...axisId(mark)}
        {...stroke}
        activeDot={{ r: 4, strokeWidth: 0 }}
        {...motion}
      >
        {labels(mark)}
      </Line>
    );
  };
  // A period still running: lines continue dashed into it.
  const drawTail = (mark: Mark) =>
    partialAt && mark.kind !== "bar" ? (
      <Line
        key={tailKey(mark.series.key)}
        {...axisId(mark)}
        type={curve}
        dataKey={tailKey(mark.series.key)}
        name={mark.series.name}
        stroke={mark.color}
        strokeWidth={lineWidth}
        strokeDasharray="4 4"
        dot={false}
        activeDot={false}
        legendType="none"
        {...motion}
      />
    ) : null;

  const legendEntries = legendItems(spec, marks);
  const position = legendPosition(display, legendEntries.length);
  const legend = position ? <Legend position={position} items={legendEntries} /> : null;
  // Across, every category gets its row, small chart or not.
  const height = across ? Math.max(plotHeight, points.length * BAR_ROW + 32) : plotHeight;
  // Each period keeps a readable width (bars side by side need more): past the
  // chart's width the plot scrolls sideways, its value axes fixed beside it,
  // rather than squeezing every period in or dropping to a coarser grain.
  const bars = marks.filter((mark) => mark.kind === "bar").length;
  const perPoint = bars ? (stacked ? 10 : Math.max(10, bars * 4 + 6)) : 6;
  const leftWidth = valueWidth(layout.left);
  const rightWidth = layout.right ? valueWidth(layout.right) : 0;
  const plotWidth = points.length * perPoint;
  const scrolls =
    !across && !layout.log && frameWidth > 0 && plotWidth + leftWidth + rightWidth > frameWidth;
  // A scrolling chart opens on its latest periods with data: a window's
  // series runs to the range's end, often days past the last row.
  let lastWithData = -1;
  for (let index = points.length - 1; index >= 0 && lastWithData < 0; index -= 1)
    if (
      marks.some((mark) => {
        const value = points[index]![mark.series.key];
        // A filled series holds 0 for a period without rows: nothing drawn there.
        return value !== null && value !== undefined && value !== 0;
      })
    )
      lastWithData = index;
  useLayoutEffect(() => {
    const element = scroller.current;
    if (!scrolls || !element) return;
    const end = lastWithData < 0 ? plotWidth : (lastWithData + 1) * perPoint + perPoint;
    element.scrollLeft = Math.max(0, Math.min(plotWidth, end) - element.clientWidth);
  }, [scrolls, points.length, lastWithData, perPoint, plotWidth]);
  const margin = { top: display?.dataLabels ? 16 : 8, right: 8, bottom: 0, left: 0 };
  /** A value axis drawn on its own, fixed beside the scrolling plot, on the same scale. */
  const axisRail = (side: "left" | "right", axis: ValueAxis, width: number) => (
    <ComposedChart
      width={width}
      height={height}
      data={[...points]}
      margin={{ ...margin, left: 0, right: 0 }}
      aria-hidden
    >
      <XAxis dataKey="x" tick={false} tickLine={false} axisLine={false} tickMargin={8} />
      <YAxis yAxisId={side} orientation={side} {...valueAxisProps(axis)} width={width} />
    </ComposedChart>
  );

  return (
    <figure
      data-slot="answer-chart"
      role="img"
      aria-label={title}
      className={cn(
        // Dragging or scrubbing the tooltip never selects tick, legend or tooltip text.
        "m-0 text-foreground select-none",
        // Grid and ticks take the theme's colours.
        "[&_.recharts-cartesian-grid_line]:stroke-border-strong",
        "[&_.recharts-cartesian-axis-tick-value]:fill-muted-foreground",
        "[&_.recharts-surface]:outline-none [&_*:focus]:outline-none",
        zoomable && "cursor-crosshair select-none",
        selectable && "[&_.recharts-bar-rectangle]:cursor-pointer",
      )}
    >
      <figcaption className="sr-only">{chartSummary(spec, data, grain)}</figcaption>
      <ChartFrame display={display} legend={legend} notes={<ChartNotes data={data} />}>
        <div ref={frame} className="min-w-0">
          {(() => {
            const plot = (
              <ComposedChart
                {...(scrolls ? { width: plotWidth, height } : {})}
                data={[...points]}
                margin={margin}
                layout={across ? "vertical" : "horizontal"}
                {...(stack === "percent" ? { stackOffset: "expand" as const } : {})}
                {...range.handlers}
                {...(selectable
                  ? {
                      onClick: (state: unknown) => {
                        const index = range.indexOf(state);
                        if (index !== null) onSelect!(layout.x, points[index]!.x);
                      },
                    }
                  : {})}
              >
                {grid === "none" ? null : (
                  <CartesianGrid
                    // The grid reads its lines off one value axis, by id: the left one when
                    // upright. Without it, Recharts falls back to an implicit axis with no
                    // ticks and draws a line at the top and bottom only.
                    {...(across ? {} : { yAxisId: "left" })}
                    syncWithTicks
                    vertical={grid === "vertical" || grid === "both"}
                    horizontal={grid === "horizontal" || grid === "both"}
                    {...(display?.gridStyle && DASHES[display.gridStyle]
                      ? { strokeDasharray: DASHES[display.gridStyle] }
                      : {})}
                  />
                )}
                {across ? (
                  <>
                    <XAxis type="number" hide={hideValues} {...valueAxisProps(layout.left)} />
                    <YAxis
                      type="category"
                      hide={hideCategories}
                      {...categoryAxisProps}
                      width={categoryWidth}
                      interval={0}
                    />
                  </>
                ) : (
                  <>
                    <XAxis
                      hide={hideCategories}
                      {...categoryAxisProps}
                      tickMargin={8}
                      minTickGap={24}
                    />
                    <YAxis
                      yAxisId="left"
                      hide={hideValues || scrolls}
                      {...valueAxisProps(layout.left)}
                      width={valueWidth(layout.left)}
                    />
                    {layout.right ? (
                      <YAxis
                        yAxisId="right"
                        orientation="right"
                        hide={display?.y2Axis?.show === false || scrolls}
                        {...valueAxisProps(layout.right)}
                        width={valueWidth(layout.right)}
                      />
                    ) : null}
                  </>
                )}
                <Tooltip
                  // Bars darken under the pointer; a line gets a faint guide.
                  cursor={
                    !hasLines
                      ? false
                      : { stroke: "currentColor", strokeOpacity: 0.2, strokeDasharray: "3 3" }
                  }
                  content={(props) => (
                    <ChartTooltip
                      {...(props as TooltipContentProps<number, string>)}
                      spec={spec}
                      series={series}
                      xLabel={xLabel}
                      partialAt={partialAt}
                    />
                  )}
                />
                {marks.map(drawMark)}
                {marks.map(drawTail)}
                {layout.references.map((line, index) => (
                  <ReferenceLine
                    key={`reference-${index}`}
                    {...(across ? { x: line.value } : { y: line.value, yAxisId: line.axis })}
                    stroke="currentColor"
                    strokeOpacity={0.55}
                    strokeDasharray="3 3"
                    label={{
                      value: line.label,
                      position: across ? "insideTopRight" : "insideTopLeft",
                      className: "fill-muted-foreground text-xs",
                    }}
                  />
                ))}
                {range.selection ? (
                  <ReferenceArea
                    yAxisId="left"
                    {...range.selection}
                    fill="currentColor"
                    fillOpacity={0.08}
                    strokeOpacity={0}
                  />
                ) : null}
              </ComposedChart>
            );
            return scrolls ? (
              <div className="flex">
                {hideValues ? null : axisRail("left", layout.left, leftWidth)}
                <div
                  ref={scroller}
                  data-slot="chart-scroll"
                  className="min-w-0 flex-1 overflow-x-auto overscroll-x-contain"
                >
                  {plot}
                </div>
                {layout.right && display?.y2Axis?.show !== false
                  ? axisRail("right", layout.right, rightWidth)
                  : null}
              </div>
            ) : (
              <ResponsiveContainer width="100%" height={height}>
                {plot}
              </ResponsiveContainer>
            );
          })()}
        </div>
      </ChartFrame>
    </figure>
  );
}

function ChartNotes({ data }: { readonly data: ChartData }) {
  const parts = [
    data.hidden
      ? `Top ${data.points.length} of ${data.points.length + data.hidden}; the table has them all.`
      : null,
  ].filter(Boolean);
  if (!parts.length) return null;
  return <p className="mt-1.5 text-xs text-muted-foreground">{parts.join(" ")}</p>;
}

"use client";
import { formatPeriod, formatValue, periodTicks, type TimeGrain } from "../../format";
import {
  funnelResult,
  stepLabel,
  steepestDrop,
  type FunnelGroup,
  type FunnelResult,
  type FunnelStep,
} from "../../charts/event-results";
import type { Row } from "../../protocol";
import { cn } from "../utils";
import { Legend, seriesColor } from "./frame";

/**
 * A funnel operation's result (AN-V3, RFC 0027): each step's entities, the
 * conversion from the step before and from the first, and the drop-off
 * between them, with the steepest drop highlighted. A breakdown draws grouped
 * bars, one per group at each step; a trend (`by`) draws each group's overall
 * conversion by cohort as lines. Every number is a column of the rows.
 */

/** Groups drawn side by side before the rest are left to the table. */
const MAX_GROUPS = 6;

const percent = (value: number | null) =>
  value === null ? "–" : formatValue(value, { kind: "percent", decimals: value < 0.1 ? 1 : 0 });
const count = (value: number) => formatValue(value, { kind: "number", decimals: 0 });

export function EventFunnelView({
  rows,
  title,
  breakdown,
  grain,
  height = 220,
}: {
  readonly rows: readonly Row[];
  /** Read by assistive technology. */
  readonly title: string;
  /** The operation's breakdown dimensions, when it had any. */
  readonly breakdown?: readonly string[] | undefined;
  /** The trend's cohort grain (`by`), for cohort labels. */
  readonly grain?: TimeGrain | undefined;
  readonly height?: number;
}) {
  const result = funnelResult(rows, breakdown);
  if (!result.groups.length)
    return (
      <p className="py-6 text-center text-base text-muted-foreground">No one entered the funnel.</p>
    );
  if (result.trend)
    return <FunnelTrend result={result} title={title} grain={grain} height={height} />;
  if (result.groups.length > 1) return <GroupedFunnel result={result} title={title} />;
  return <SingleFunnel steps={result.groups[0]!.steps} title={title} />;
}

function SingleFunnel({
  steps,
  title,
}: {
  readonly steps: readonly FunnelStep[];
  readonly title: string;
}) {
  const peak = Math.max(1, ...steps.map((step) => step.entities));
  const worst = steepestDrop(steps);
  return (
    <figure data-slot="answer-chart" data-chart="event-funnel" aria-label={title} className="m-0">
      <figcaption className="sr-only">
        {`Funnel: ${steps
          .map(
            (step) =>
              `${stepLabel(step.name)} ${count(step.entities)} (${percent(step.fromFirst)} of the first step)`,
          )
          .join(", ")}.`}
      </figcaption>
      <ol className="space-y-1">
        {steps.map((step, index) => (
          <li key={step.name} data-step={step.name}>
            {index > 0 ? (
              <p
                data-slot="funnel-dropoff"
                data-steepest={step === worst || undefined}
                className={cn(
                  "flex items-center gap-1.5 py-0.5 pl-[9.5rem] text-xs tabular-nums",
                  step === worst ? "font-medium text-destructive" : "text-muted-foreground",
                )}
              >
                <span aria-hidden>↓</span>
                {percent(step.fromPrevious)} continued · {count(step.dropoff)} dropped off
                {step === worst ? <span>· biggest drop</span> : null}
              </p>
            ) : null}
            <div className="grid grid-cols-[minmax(0,9rem)_1fr_auto] items-center gap-2 text-base">
              <span className="truncate text-muted-foreground" title={stepLabel(step.name)}>
                {stepLabel(step.name)}
              </span>
              <div className="relative h-6 rounded-[3px] bg-muted/40">
                <div
                  className="absolute inset-y-0 left-0 rounded-[3px]"
                  style={{
                    width: `${Math.max(step.entities ? 1 : 0, (step.entities / peak) * 100)}%`,
                    background: seriesColor(0),
                    opacity: 1 - index * (0.5 / Math.max(1, steps.length)),
                  }}
                />
              </div>
              <span className="w-32 text-right tabular-nums">
                {count(step.entities)}
                <span className="ml-1 text-xs text-muted-foreground">
                  {percent(step.fromFirst)}
                </span>
              </span>
            </div>
          </li>
        ))}
      </ol>
    </figure>
  );
}

function GroupedFunnel({
  result,
  title,
}: {
  readonly result: FunnelResult;
  readonly title: string;
}) {
  const groups = result.groups.slice(0, MAX_GROUPS);
  const peak = Math.max(1, ...groups.flatMap((group) => group.steps.map((step) => step.entities)));
  const stepOf = (group: FunnelGroup, name: string) =>
    group.steps.find((step) => step.name === name);
  return (
    <figure data-slot="answer-chart" data-chart="event-funnel" aria-label={title} className="m-0">
      <figcaption className="sr-only">{`Funnel by ${result.breakdown.join(", ")}: ${groups
        .map((group) => `${group.label} ${percent(group.steps.at(-1)?.fromFirst ?? null)} overall`)
        .join(", ")}.`}</figcaption>
      <div className="space-y-2">
        {result.steps.map((name, index) => (
          <div key={name} className="grid grid-cols-[minmax(0,9rem)_1fr] gap-2 text-base">
            <span className="truncate pt-0.5 text-muted-foreground" title={stepLabel(name)}>
              {stepLabel(name)}
            </span>
            <div className="space-y-0.5">
              {groups.map((group, position) => {
                const step = stepOf(group, name);
                const entities = step?.entities ?? 0;
                return (
                  <div
                    key={group.key}
                    className="grid grid-cols-[1fr_auto] items-center gap-2"
                    title={`${group.label} · ${stepLabel(name)}: ${count(entities)}${
                      index > 0 ? `, ${percent(step?.fromPrevious ?? null)} of the step before` : ""
                    }`}
                  >
                    <div className="relative h-3.5">
                      <div
                        className="absolute inset-y-0 left-0 rounded-[2px]"
                        style={{
                          width: `${Math.max(entities ? 1 : 0, (entities / peak) * 100)}%`,
                          background: seriesColor(position),
                        }}
                      />
                    </div>
                    <span className="w-28 text-right text-xs tabular-nums">
                      {count(entities)}
                      {index > 0 ? (
                        <span
                          className={cn(
                            "ml-1",
                            step && step === steepestDrop(group.steps)
                              ? "text-destructive"
                              : "text-muted-foreground",
                          )}
                        >
                          {percent(step?.fromPrevious ?? null)}
                        </span>
                      ) : null}
                    </span>
                  </div>
                );
              })}
            </div>
          </div>
        ))}
      </div>
      <Legend
        items={groups.map((group, position) => ({
          key: group.key,
          name: `${group.label} · ${percent(group.steps.at(-1)?.fromFirst ?? null)} overall`,
          color: seriesColor(position),
        }))}
      />
    </figure>
  );
}

/** Overall conversion (last step over first) by cohort, one line per breakdown group. */
function FunnelTrend({
  result,
  title,
  grain,
  height,
}: {
  readonly result: FunnelResult;
  readonly title: string;
  readonly grain?: TimeGrain | undefined;
  readonly height: number;
}) {
  const cohorts = [...new Set(result.groups.map((group) => group.cohort ?? ""))].sort();
  const lines = new Map<string, { label: string; points: Map<string, FunnelStep | undefined> }>();
  for (const group of result.groups) {
    const key = group.label;
    let line = lines.get(key);
    if (!line) {
      line = { label: group.label, points: new Map() };
      lines.set(key, line);
    }
    line.points.set(group.cohort ?? "", group.steps.at(-1));
  }
  const shown = [...lines.values()].slice(0, MAX_GROUPS);
  const width = 600;
  const plot = { left: 40, right: 8, top: 8, bottom: 22 };
  const inner = {
    w: width - plot.left - plot.right,
    h: Math.max(80, height) - plot.top - plot.bottom,
  };
  const max = Math.max(
    0.01,
    ...shown.flatMap((line) => [...line.points.values()].map((step) => step?.fromFirst ?? 0)),
  );
  const x = (index: number) =>
    plot.left + (cohorts.length > 1 ? (index / (cohorts.length - 1)) * inner.w : inner.w / 2);
  const y = (value: number) => plot.top + inner.h - (value / max) * inner.h;
  const label = (cohort: string) => formatPeriod(cohort, grain);
  const tick = periodTicks(cohorts, grain);
  const lastStep = result.steps.at(-1) ?? "";
  return (
    <figure
      data-slot="answer-chart"
      data-chart="event-funnel-trend"
      aria-label={title}
      className="m-0"
    >
      <figcaption className="sr-only">{`Conversion to ${stepLabel(lastStep)} by cohort.`}</figcaption>
      <svg
        viewBox={`0 0 ${width} ${Math.max(80, height)}`}
        className="h-auto w-full overflow-visible text-muted-foreground"
        role="img"
        aria-label={`Conversion to ${stepLabel(lastStep)} by cohort`}
      >
        {[0, 0.5, 1].map((tick) => (
          <g key={tick}>
            <line
              x1={plot.left}
              x2={width - plot.right}
              y1={y(max * tick)}
              y2={y(max * tick)}
              stroke="currentColor"
              strokeOpacity={0.15}
            />
            <text
              x={plot.left - 6}
              y={y(max * tick) + 3}
              textAnchor="end"
              fontSize={10}
              fill="currentColor"
            >
              {percent(max * tick)}
            </text>
          </g>
        ))}
        {cohorts.map((cohort, index) =>
          index === 0 || index === cohorts.length - 1 || cohorts.length <= 6 ? (
            <text
              key={cohort}
              x={x(index)}
              y={plot.top + inner.h + 15}
              textAnchor="middle"
              fontSize={10}
              fill="currentColor"
            >
              {tick(cohort)}
            </text>
          ) : null,
        )}
        {shown.map((line, position) => {
          const points = cohorts
            .map((cohort, index) => ({ cohort, index, step: line.points.get(cohort) }))
            .filter((point) => point.step?.fromFirst !== null && point.step !== undefined);
          return (
            <g key={line.label}>
              <polyline
                fill="none"
                stroke={seriesColor(position)}
                strokeWidth={2}
                points={points
                  .map((point) => `${x(point.index)},${y(point.step!.fromFirst!)}`)
                  .join(" ")}
              />
              {points.map((point) => (
                <circle
                  key={point.cohort}
                  cx={x(point.index)}
                  cy={y(point.step!.fromFirst!)}
                  r={3}
                  fill={seriesColor(position)}
                >
                  <title>{`${line.label} · ${label(point.cohort)}: ${percent(point.step!.fromFirst)} reached ${stepLabel(lastStep)} (${count(point.step!.entities)})`}</title>
                </circle>
              ))}
            </g>
          );
        })}
      </svg>
      {shown.length > 1 ? (
        <Legend
          items={shown.map((line, position) => ({
            key: line.label,
            name: line.label,
            color: seriesColor(position),
          }))}
        />
      ) : null}
    </figure>
  );
}

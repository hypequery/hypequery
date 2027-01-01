"use client";
import { formatCompact, formatPeriod, formatValue, isNumericColumn } from "../../format";
import { nextPeriod, periodTime } from "../../charts/results";
import type { TimeGrain } from "../../format";
import type { ChartSpec, Row } from "../../protocol";
import { cn } from "../utils";
import { formatOf, labelOf, numeric, percentScale } from "./data";
import type { ChartViewProps } from "./view";

/**
 * One figure per measure. Over time, the latest period's, named under it; with
 * a compare or shift calculation, each figure says how it changed against the
 * earlier period (AN-V1). In a titled tile (`compact`) figures read short
 * ("$19.8M", the exact value on hover) and a lone one goes unnamed, as the
 * title names it.
 */
export function KpiView({ spec, rows, grain, compact }: ChartViewProps) {
  const time = grain !== undefined || rows.some((row) => typeof row.period === "string");
  const { row, partial } = time ? kpiRow(spec, rows, grain) : { row: rows[0]!, partial: false };
  const measures = spec.y?.length
    ? spec.y
    : Object.keys(row).filter((column) => isNumericColumn(rows, column) && column !== "period");
  return (
    <div data-slot="answer-kpis" className="flex flex-wrap gap-x-10 gap-y-4 py-2">
      {measures.map((measure) => {
        const format = formatOf(spec, measure);
        const value = numeric(row[measure]);
        const scale = percentScale(rows, measure, format);
        const scaled = value === null ? null : value * scale;
        const exact = formatValue(scaled, format);
        const shown = compact ? formatCompact(scaled, format) : exact;
        return (
          <div key={measure}>
            <div
              className="text-4xl font-semibold leading-tight tabular-nums text-foreground"
              title={shown === exact ? undefined : exact}
            >
              {shown === exact ? (
                exact
              ) : (
                <>
                  <span aria-hidden>{shown}</span>
                  <span className="sr-only">{exact}</span>
                </>
              )}
            </div>
            {compact && measures.length === 1 ? null : (
              <div className="mt-1 text-base text-muted-foreground">{labelOf(spec, measure)}</div>
            )}
            {kpiDeltas(spec, row, measure).map((delta) => (
              <Delta key={delta.column} delta={delta} format={format} scale={scale} />
            ))}
          </div>
        );
      })}
      {time && typeof row.period === "string" ? (
        <div data-slot="kpi-period" className="-mt-2 basis-full text-xs text-muted-foreground">
          {formatPeriod(row.period, grain)}
          {partial ? " (so far)" : ""}
        </div>
      ) : null}
    </div>
  );
}

/**
 * The row a number shows over time: the latest period's. When that period is
 * still running (this month, so far) and the number compares against an
 * earlier one, a part-period against a whole one would read as a fall, so
 * it shows the last complete period instead; with none, the running period,
 * marked `partial`.
 */
export function kpiRow(
  spec: ChartSpec,
  rows: readonly Row[],
  grain: TimeGrain | undefined,
  now = Date.now(),
): { readonly row: Row; readonly partial: boolean } {
  const row = latest(rows);
  const running = (each: Row) =>
    grain !== undefined &&
    typeof each.period === "string" &&
    nextPeriod(periodTime(each.period), grain) > now;
  if (!running(row)) return { row, partial: false };
  const compared = Object.keys(spec.previous ?? {}).length > 0;
  const complete = rows.filter((each) => typeof each.period === "string" && !running(each));
  return compared && complete.length
    ? { row: latest(complete), partial: false }
    : { row, partial: true };
}

/** The row of the latest period. */
function latest(rows: readonly Row[]): Row {
  return rows.reduce((best, row) =>
    typeof row.period === "string" &&
    (typeof best.period !== "string" || periodTime(row.period) > periodTime(best.period))
      ? row
      : best,
  );
}

/** A figure's change against one earlier period. */
export type KpiDelta = {
  /** The column holding the earlier value. */
  readonly column: string;
  /** "previous month", "previous year". */
  readonly period: string;
  readonly previous: number | null;
  readonly change: number | null;
  /** The change over the earlier value, as Core's `percentChange`: null when it was 0 or missing. */
  readonly ratio: number | null;
};

/**
 * A measure's changes in one row, against each earlier period the chart
 * knows for it (`spec.previous`, from the query's compare and shift
 * calculations). Worked out from the row's own values, the way Core's
 * `percentChange` does: (current − previous) / previous.
 */
export function kpiDeltas(spec: ChartSpec, row: Row, measure: string): KpiDelta[] {
  const current = numeric(row[measure]);
  return Object.entries(spec.previous ?? {}).flatMap(([column, { of, period }]) => {
    if (of !== measure) return [];
    const previous = numeric(row[column]);
    const change = current !== null && previous !== null ? current - previous : null;
    const ratio = change !== null && previous ? change / previous : null;
    return [{ column, period, previous, change, ratio }];
  });
}

function Delta({
  delta,
  format,
  scale,
}: {
  readonly delta: KpiDelta;
  readonly format: ChartSpec["format"];
  readonly scale: number;
}) {
  const { change, ratio, period } = delta;
  if (change === null)
    return (
      <div data-slot="kpi-delta" className="mt-1 text-xs text-muted-foreground">
        No value for the {period}
      </div>
    );
  const direction = change > 0 ? "up" : change < 0 ? "down" : "flat";
  // The arrow carries the sign. A percent changes by percentage points (40% to
  // 42% is 2 pp, not 5%); otherwise a % when there is one to give. From
  // nothing there is none, and the change would only repeat the number.
  const fromNothing = ratio === null && change !== 0 && format?.kind !== "percent";
  const amount =
    format?.kind === "percent"
      ? `${formatValue(Math.abs(change) * scale * 100, { kind: "number", decimals: 1 })} pp`
      : ratio !== null
        ? formatValue(Math.abs(ratio), { kind: "percent", decimals: 1 })
        : fromNothing
          ? `from ${formatValue(0, format)}`
          : formatValue(0, format);
  return (
    <div
      data-slot="kpi-delta"
      data-direction={direction}
      className="mt-1 flex items-center gap-1 text-xs tabular-nums"
    >
      <span
        className={cn(
          "font-medium",
          direction === "up" && "text-success",
          direction === "down" && "text-destructive",
          direction === "flat" && "text-muted-foreground",
        )}
      >
        <span aria-hidden>{direction === "up" ? "▲ " : direction === "down" ? "▼ " : ""}</span>
        <span className="sr-only">
          {direction === "up" ? "Up " : direction === "down" ? "Down " : "No change, "}
        </span>
        {amount}
      </span>
      <span className="text-muted-foreground">{fromNothing ? `(${period})` : `vs ${period}`}</span>
    </div>
  );
}

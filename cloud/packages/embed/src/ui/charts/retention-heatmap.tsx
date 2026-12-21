"use client";
import { formatLabel, formatPeriod, formatValue, type TimeGrain } from "../../format";
import { retentionCurve, retentionResult, type RetentionGroup } from "../../charts/event-results";
import type { Row } from "../../protocol";
import { cn } from "../utils";
import { seriesColor } from "./frame";

/**
 * A retention operation's result (AN-V3, RFC 0027) as a cohort heatmap: a
 * row per cohort, with its size, and a column per period after it, each cell
 * the share of the cohort that came back, shaded by it, with the counts on
 * hover. Periods RFC 0027 leaves out (not yet fully covered) stay blank, so
 * the grid reads as the usual triangle. A breakdown draws one grid per group.
 */

/** Cohort rows drawn per grid; the table has the rest. */
const MAX_COHORTS = 40;
const MAX_GROUPS = 4;

const percent = (value: number | null) =>
  value === null ? "–" : formatValue(value, { kind: "percent", decimals: value < 0.1 ? 1 : 0 });
const count = (value: number) => formatValue(value, { kind: "number", decimals: 0 });

const PERIOD_NAMES: Partial<Record<TimeGrain, string>> = {
  day: "Day",
  week: "Week",
  month: "Month",
};

export function RetentionView({
  rows,
  title,
  breakdown,
  grain,
}: {
  readonly rows: readonly Row[];
  readonly title: string;
  readonly breakdown?: readonly string[] | undefined;
  /** The cohort grain, for cohort and period labels. */
  readonly grain?: TimeGrain | undefined;
}) {
  const result = retentionResult(rows, breakdown);
  if (!result.groups.length || !result.periods.length)
    return (
      <p className="py-6 text-center text-base text-muted-foreground">
        No cohort has a full period to report yet.
      </p>
    );
  const groups = result.groups.slice(0, MAX_GROUPS);
  return (
    <figure
      data-slot="answer-chart"
      data-chart="retention"
      aria-label={title}
      className="m-0 space-y-4"
    >
      <figcaption className="sr-only">{`Retention by cohort and ${(PERIOD_NAMES[grain ?? "day"] ?? "period").toLowerCase()}.`}</figcaption>
      {groups.map((group, index) => (
        <RetentionGrid
          key={group.key}
          group={group}
          periods={result.periods}
          grain={grain}
          heading={result.breakdown.length ? group.label : null}
          color={seriesColor(index)}
        />
      ))}
    </figure>
  );
}

function RetentionGrid({
  group,
  periods,
  grain,
  heading,
  color,
}: {
  readonly group: RetentionGroup;
  readonly periods: readonly number[];
  readonly grain?: TimeGrain | undefined;
  readonly heading: string | null;
  readonly color: string;
}) {
  const cohorts = group.cohorts.slice(-MAX_COHORTS);
  const unit = PERIOD_NAMES[grain ?? "day"] ?? "Period";
  const cohortLabel = (cohort: string) => formatPeriod(cohort, grain);
  const curve = retentionCurve(group, periods);
  return (
    <div className="overflow-x-auto" data-slot="retention-grid">
      {heading ? <p className="mb-1 text-base font-medium">{formatLabel(heading)}</p> : null}
      <table className="w-full border-separate border-spacing-0.5 text-xs">
        <thead>
          <tr>
            <th scope="col" className="text-left font-normal text-muted-foreground">
              Cohort
            </th>
            <th scope="col" className="pr-1 text-right font-normal text-muted-foreground">
              Size
            </th>
            {periods.map((period) => (
              <th key={period} scope="col" className="px-0.5 font-normal text-muted-foreground">
                {`${unit} ${period}`}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {cohorts.map((cohort) => (
            <tr key={cohort.cohort}>
              <th scope="row" className="truncate pr-1 text-left font-normal text-muted-foreground">
                {cohortLabel(cohort.cohort)}
              </th>
              <td className="pr-1 text-right tabular-nums">{count(cohort.entities)}</td>
              {periods.map((period) => {
                const cell = cohort.cells.get(period);
                if (!cell) return <td key={period} aria-label="Not yet observed" />;
                const share = Math.min(1, Math.max(0, cell.rate ?? 0));
                return (
                  <td
                    key={period}
                    data-rate={cell.rate ?? undefined}
                    title={`${cohortLabel(cohort.cohort)} · ${unit} ${period}: ${count(cell.retained)} of ${count(cohort.entities)} came back (${percent(cell.rate)})`}
                    className={cn(
                      "h-6 min-w-10 rounded-[2px] text-center tabular-nums",
                      share > 0.55 ? "text-white" : "text-foreground",
                    )}
                    style={{
                      background: `color-mix(in oklab, ${color} ${Math.round(6 + share * 94)}%, transparent)`,
                    }}
                  >
                    {percent(cell.rate)}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr>
            <th scope="row" className="pr-1 pt-1 text-left font-medium">
              All cohorts
            </th>
            <td className="pr-1 pt-1 text-right tabular-nums">
              {count(group.cohorts.reduce((sum, cohort) => sum + cohort.entities, 0))}
            </td>
            {curve.map((point) => (
              <td
                key={point.period}
                className="pt-1 text-center font-medium tabular-nums"
                title={`${unit} ${point.period}: ${count(point.retained)} of ${count(point.entities)} came back, across the cohorts it covers`}
              >
                {percent(point.rate)}
              </td>
            ))}
          </tr>
        </tfoot>
      </table>
    </div>
  );
}

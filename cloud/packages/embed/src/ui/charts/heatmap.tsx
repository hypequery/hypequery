"use client";
import {
  formatCompact,
  formatLabel,
  formatPeriod,
  formatValue,
  isDateColumn,
  periodTicks,
} from "../../format";
import { cn } from "../utils";
import { budgetOf } from "../../charts";
import { OTHER } from "../../charts/results";
import { formatOf, labelOf, numeric } from "./data";
import { colorOf } from "./frame";
import type { ChartViewProps } from "./view";

/** A measure across two axes as shaded cells: darker is more. */
export function HeatmapView({ spec, rows, title, grain, height }: ChartViewProps) {
  const x = spec.x ?? "period";
  const y = spec.series;
  const measure = spec.y?.[0];
  if (!y || !measure)
    return (
      <p className="py-6 text-center text-base text-muted-foreground">
        A heatmap needs two fields.
      </p>
    );
  const label = (field: string, value: unknown) =>
    (field === "period" && grain) || isDateColumn(rows, field)
      ? formatPeriod(value, grain)
      : formatLabel(value);
  const columns: string[] = [];
  const lines: string[] = [];
  const cells = new Map<string, number>();
  const raw = new Map<string, unknown>();
  for (const row of rows) {
    const cx = String(row[x] ?? "");
    const cy = String(row[y] ?? "");
    if (!raw.has(`x${cx}`)) {
      raw.set(`x${cx}`, row[x]);
      columns.push(cx);
    }
    if (!raw.has(`y${cy}`)) {
      raw.set(`y${cy}`, row[y]);
      lines.push(cy);
    }
    const value = numeric(row[measure]);
    if (value !== null) cells.set(`${cx}\u0000${cy}`, (cells.get(`${cx}\u0000${cy}`) ?? 0) + value);
  }
  // The server's "Other" sorts last, and doesn't count against the cut.
  const byLabel = (a: string, b: string) =>
    a === OTHER ? 1 : b === OTHER ? -1 : a.localeCompare(b, undefined, { numeric: true });
  if (isDateColumn(rows, x) || x === "period") columns.sort();
  else columns.sort(byLabel);
  lines.sort(byLabel);
  const budget = budgetOf("heatmap");
  const cut = (keys: readonly string[], size: number) =>
    keys.slice(0, keys.includes(OTHER) ? size + 1 : size);
  const shownColumns = cut(columns, budget.columns ?? 60);
  const shownLines = cut(lines, budget.categories ?? 40);
  // "Other" sums everything else, so it would wash out the scale: it takes the darkest shade.
  const values = [...cells.entries()]
    .filter(([at]) => !at.split("\u0000").includes(OTHER))
    .map(([, value]) => value);
  const low = Math.min(0, ...values);
  const high = Math.max(...values, low + 1);
  const format = formatOf(spec, measure);
  const color = colorOf(spec.display, labelOf(spec, measure), 0);
  const writes = spec.display?.dataLabels ?? shownColumns.length * shownLines.length <= 60;
  const rowHeight = Math.max(
    18,
    Math.min(32, Math.floor((height - 24) / Math.max(1, shownLines.length))),
  );
  const columnLabel =
    (x === "period" && grain) || isDateColumn(rows, x)
      ? periodTicks(shownColumns, grain)
      : formatLabel;
  return (
    <figure data-slot="answer-chart" aria-label={title} className="m-0 overflow-x-auto select-none">
      <figcaption className="sr-only">{`Heatmap of ${labelOf(spec, measure)} by ${labelOf(spec, x)} and ${labelOf(spec, y)}.`}</figcaption>
      <table className="w-full border-separate border-spacing-0.5 text-xs">
        <thead>
          <tr>
            <th className="sr-only">{labelOf(spec, y)}</th>
            {shownColumns.map((column) => (
              <th
                key={column}
                scope="col"
                className="truncate px-0.5 font-normal text-muted-foreground"
                title={label(x, raw.get(`x${column}`))}
              >
                {columnLabel(raw.get(`x${column}`))}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {shownLines.map((line) => (
            <tr key={line}>
              <th
                scope="row"
                className="max-w-32 truncate pr-1 text-left font-normal text-muted-foreground"
              >
                {label(y, raw.get(`y${line}`))}
              </th>
              {shownColumns.map((column) => {
                const value = cells.get(`${column}\u0000${line}`);
                const share =
                  value === undefined ? 0 : Math.min(1, Math.max(0, (value - low) / (high - low)));
                return (
                  <td
                    key={column}
                    title={`${label(y, raw.get(`y${line}`))} · ${label(x, raw.get(`x${column}`))}: ${formatValue(value ?? null, format)}`}
                    className={cn(
                      "rounded-[2px] text-center tabular-nums",
                      share > 0.55 ? "text-white" : "text-foreground",
                    )}
                    style={{
                      height: rowHeight,
                      background:
                        value === undefined
                          ? "transparent"
                          : `color-mix(in oklab, ${color} ${Math.round(8 + share * 92)}%, transparent)`,
                    }}
                  >
                    {writes && value !== undefined
                      ? formatValue(value, {
                          ...format,
                          kind: format?.kind ?? "number",
                          compact: true,
                        })
                      : null}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
      <div className="mt-2 flex items-center gap-2 text-xs text-muted-foreground">
        <span className="tabular-nums">{formatCompact(low, format)}</span>
        <span
          aria-hidden
          className="h-2 w-24 rounded-full"
          style={{
            background: `linear-gradient(to right, color-mix(in oklab, ${color} 8%, transparent), ${color})`,
          }}
        />
        <span className="tabular-nums">{formatCompact(high, format)}</span>
        {columns.length > shownColumns.length || lines.length > shownLines.length ? (
          <span>· some cells aren&apos;t shown; the table has them all</span>
        ) : null}
      </div>
    </figure>
  );
}

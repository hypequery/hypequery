"use client";
import {
  Cell,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  type TooltipContentProps,
} from "recharts";
import {
  formatCompact,
  formatLabel,
  formatPeriod,
  formatValue,
  isDateColumn,
  type TimeGrain,
} from "../../format";
import type { ChartSpec, Row } from "../../protocol";
import { ChartFrame, colorOf, Legend, legendPosition } from "./frame";
import { budgetOf } from "../../charts/kinds";
import { OTHER } from "../../charts/results";
import { formatOf, labelOf, numeric, percentScale } from "./data";
import type { ChartViewProps } from "./view";

/**
 * Charts of parts of a whole: pie, donut and funnel. Each part is a
 * value of the axis field with the first measure, or, with nothing to group
 * by, a measure of the one row (`partsOf`).
 */

/** Slices drawn by name before the rest are summed as "Other". */
const MAX_SLICES = 8;

type Part = {
  readonly key: string;
  readonly name: string;
  readonly value: number;
  readonly measure: string;
};

/**
 * The parts a pie or funnel shows: each value of the axis field with the
 * first measure, or, with nothing to group by, each measure of the one row.
 */
export function partsOf(
  spec: ChartSpec,
  rows: readonly Row[],
  grain: TimeGrain | undefined,
  options: { readonly cap?: number; readonly keepOrder?: boolean } = {},
): Part[] {
  const measures = spec.y ?? [];
  if (!spec.x || spec.x === undefined) {
    const row = rows[0] ?? {};
    return measures.map((measure, index) => ({
      key: `p${index}`,
      name: labelOf(spec, measure),
      value: (numeric(row[measure]) ?? 0) * percentScale(rows, measure, formatOf(spec, measure)),
      measure,
    }));
  }
  const measure = measures[0]!;
  const time = grain !== undefined || isDateColumn(rows, spec.x);
  const scale = percentScale(rows, measure, formatOf(spec, measure));
  const totals = new Map<string, number>();
  const order: string[] = [];
  for (const row of rows) {
    const name = time ? formatPeriod(row[spec.x], grain) : formatLabel(row[spec.x]);
    if (!totals.has(name)) order.push(name);
    totals.set(name, (totals.get(name) ?? 0) + (numeric(row[measure]) ?? 0) * scale);
  }
  // An "Other" the server built is the remainder, kept last.
  const serverOther = totals.get(OTHER);
  totals.delete(OTHER);
  const listed = order.filter((name) => name !== OTHER);
  const sort = spec.display?.order ?? (options.keepOrder ? null : "value-desc");
  const ranked = [...listed];
  if (sort === "label") ranked.sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  else if (sort) {
    const up = sort === "value-asc" ? 1 : -1;
    ranked.sort((a, b) => up * (totals.get(a)! - totals.get(b)!));
  }
  const cap = spec.display?.topN ?? options.cap ?? budgetOf(spec.type).categories ?? MAX_SLICES;
  const named = ranked.length > cap + 1 ? ranked.slice(0, cap) : ranked;
  const parts = named.map((name, index) => ({
    key: `p${index}`,
    name,
    value: totals.get(name)!,
    measure,
  }));
  const rest = ranked.slice(named.length).reduce((sum, name) => sum + totals.get(name)!, 0);
  if (named.length < ranked.length || serverOther !== undefined)
    parts.push({ key: "other", name: OTHER, value: rest + (serverOther ?? 0), measure });
  return parts;
}

function PartTooltip({
  active,
  payload,
  spec,
  total,
}: TooltipContentProps<number, string> & { readonly spec: ChartSpec; readonly total: number }) {
  const entry = payload?.[0];
  if (!active || !entry) return null;
  const part = entry.payload as Part;
  return (
    <div className="min-w-32 rounded-md border border-border bg-popover px-2 py-1.5 text-xs text-popover-foreground shadow-md">
      <div className="mb-0.5 font-medium">{part.name}</div>
      <div className="tabular-nums">
        {formatValue(part.value, formatOf(spec, part.measure))}
        {total ? (
          <span className="text-muted-foreground">
            {" "}
            · {formatValue(part.value / total, { kind: "percent", decimals: 1 })}
          </span>
        ) : null}
      </div>
    </div>
  );
}

export function PieView({ spec, rows, title, grain, height, onSelect }: ChartViewProps) {
  const display = spec.display;
  // Negative parts can't be slices.
  const parts = partsOf(spec, rows, grain).filter((part) => part.value > 0);
  const total = parts.reduce((sum, part) => sum + part.value, 0);
  const colors = parts.map((part, index) => colorOf(display, part.name, index));
  const donut = spec.type === "donut";
  const position = legendPosition({ ...display, legend: display?.legend ?? "right" }, parts.length);
  const legend = !position ? null : (
    <Legend
      position={position}
      centered
      items={parts.map((part, index) => ({
        key: part.key,
        name: part.name,
        color: colors[index]!,
      }))}
    />
  );
  const share = (value: number) => formatValue(total ? value / total : 0, { kind: "percent" });
  if (!parts.length)
    return (
      <p className="py-6 text-center text-base text-muted-foreground">Nothing to show as parts.</p>
    );
  return (
    <figure
      data-slot="answer-chart"
      role="img"
      aria-label={title}
      className="m-0 text-foreground select-none [&_.recharts-surface]:outline-none"
    >
      <figcaption className="sr-only">
        {`${donut ? "Donut" : "Pie"} chart: ${parts
          .slice(0, 5)
          .map((part) => `${part.name} ${share(part.value)}`)
          .join(", ")}.`}
      </figcaption>
      <ChartFrame display={{ ...display, legend: display?.legend ?? "right" }} legend={legend}>
        <div className="relative">
          <ResponsiveContainer width="100%" height={height}>
            <PieChart>
              <Pie
                data={parts}
                dataKey="value"
                nameKey="name"
                innerRadius={donut ? "58%" : 0}
                outerRadius="88%"
                paddingAngle={donut ? 1.5 : 0}
                stroke="var(--card, #fff)"
                strokeWidth={1}
                isAnimationActive={false}
                {...(display?.dataLabels
                  ? {
                      // Inside each slice, at its middle, so none falls off the chart's edge.
                      label: (props: {
                        cx?: number;
                        cy?: number;
                        midAngle?: number;
                        innerRadius?: number;
                        outerRadius?: number;
                        value?: number;
                      }) => {
                        const {
                          cx = 0,
                          cy = 0,
                          midAngle = 0,
                          innerRadius = 0,
                          outerRadius = 0,
                        } = props;
                        const value = Number(props.value ?? 0);
                        if (!total || value / total < 0.04) return null;
                        const radius =
                          innerRadius + (outerRadius - innerRadius) * (donut ? 0.5 : 0.62);
                        const angle = (-midAngle * Math.PI) / 180;
                        return (
                          <text
                            x={cx + radius * Math.cos(angle)}
                            y={cy + radius * Math.sin(angle)}
                            textAnchor="middle"
                            dominantBaseline="central"
                            className="fill-white text-xs font-medium"
                          >
                            {share(value)}
                          </text>
                        );
                      },
                      labelLine: false,
                    }
                  : {})}
                {...(onSelect && spec.x
                  ? {
                      onClick: (part: { name?: string }) => {
                        if (part.name && part.name !== OTHER) onSelect(spec.x!, part.name);
                      },
                      className: "cursor-pointer",
                    }
                  : {})}
              >
                {parts.map((part, index) => (
                  <Cell key={part.key} fill={colors[index]} />
                ))}
              </Pie>
              <Tooltip
                content={(props) => (
                  <PartTooltip
                    {...(props as TooltipContentProps<number, string>)}
                    spec={spec}
                    total={total}
                  />
                )}
              />
            </PieChart>
          </ResponsiveContainer>
          {donut ? (
            <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center">
              <span className="text-lg font-semibold tabular-nums">
                {formatCompact(total, formatOf(spec, parts[0]!.measure))}
              </span>
              <span className="text-xs text-muted-foreground">Total</span>
            </div>
          ) : null}
        </div>
      </ChartFrame>
    </figure>
  );
}

/** Stages top to bottom, each as wide as its share of the first, with the step's conversion. */
export function FunnelView({ spec, rows, title, grain, height }: ChartViewProps) {
  // A funnel's stages keep the order they come in: that is the funnel.
  const parts = partsOf(spec, rows, grain, { cap: 12, keepOrder: true });
  const first = parts[0]?.value ?? 0;
  const peak = Math.max(0, ...parts.map((part) => part.value));
  const percent = (value: number) => formatValue(value, { kind: "percent" });
  return (
    <figure
      data-slot="answer-chart"
      aria-label={title}
      className="m-0 space-y-1.5 select-none"
      style={{ minHeight: Math.min(height, parts.length * 34) }}
    >
      <figcaption className="sr-only">{`Funnel: ${parts.map((part) => `${part.name} ${formatValue(part.value)}`).join(", ")}.`}</figcaption>
      {parts.map((part, index) => {
        const previous = index > 0 ? parts[index - 1]!.value : null;
        const color = colorOf(spec.display, part.name, 0);
        return (
          <div
            key={part.key}
            className="grid grid-cols-[minmax(0,9rem)_1fr_auto] items-center gap-2 text-base"
          >
            <span className="truncate text-muted-foreground" title={part.name}>
              {part.name}
            </span>
            <div className="flex h-6 items-center justify-center">
              <div
                className="h-full rounded-[3px]"
                style={{
                  width: `${peak ? Math.max(2, (part.value / peak) * 100) : 0}%`,
                  background: color,
                  opacity: 1 - index * (0.5 / Math.max(1, parts.length)),
                }}
              />
            </div>
            <span className="w-28 text-right tabular-nums">
              {formatValue(part.value, formatOf(spec, part.measure))}
              <span className="ml-1 text-xs text-muted-foreground">
                {previous === null ? "" : previous ? percent(part.value / previous) : "–"}
              </span>
            </span>
          </div>
        );
      })}
      {parts.length > 1 && first ? (
        <p className="pt-1 text-xs text-muted-foreground">
          {percent(parts.at(-1)!.value / first)} of {parts[0]!.name} reach {parts.at(-1)!.name};
          each step shows its conversion from the one before.
        </p>
      ) : null}
    </figure>
  );
}

"use client";
import type { TimeGrain } from "../../format";
import type { ChartSpec, Row } from "../../protocol";
import { CHART_VIEWS } from "./registry";
import type { ChartInteractions } from "./view";

/** A chart's height in a card; a tall tile's is twice it. */
export const CHART_HEIGHT = 220;

/**
 * Draws a chart spec from result rows, for the app and the embedded chat alike:
 * it looks the spec's type up in `CHART_VIEWS` and hands it the rows. Every
 * label and number comes from the rows; series take the categorical
 * `--chart-*` tokens in order (the host sets them from its theme) unless the
 * chart pins a colour.
 */
export function AnswerChart({
  spec,
  rows,
  title,
  grain,
  compact = false,
  height = CHART_HEIGHT,
  ...interactions
}: {
  readonly spec: ChartSpec;
  readonly rows: readonly Row[];
  /** Read by assistive technology; the table view is the full alternative. */
  readonly title: string;
  /** The query's time grain, for period labels, gaps and partial periods. */
  readonly grain?: TimeGrain | undefined;
  /** For a titled tile, e.g. on a dashboard: KPIs read compact, a lone one unnamed. */
  readonly compact?: boolean;
  /** The chart's height in pixels; charts of several scale with it. */
  readonly height?: number;
} & ChartInteractions) {
  if (rows.length === 0)
    return <p className="py-6 text-center text-base text-muted-foreground">No rows matched.</p>;
  const { View } = CHART_VIEWS[spec.type] ?? CHART_VIEWS.table;
  return (
    <View
      spec={spec}
      rows={rows}
      title={title}
      grain={grain}
      height={height}
      compact={compact}
      {...interactions}
    />
  );
}

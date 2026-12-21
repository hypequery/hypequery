import type { TimeGrain } from "../../format";
import { CHART_KINDS } from "../../charts/kinds";
import type { ChartSpec, Row } from "../../protocol";
import { chartData } from "./data";
import { partsOf } from "./parts";

/**
 * The series a chart draws from these rows, by name: what a colour can be
 * pinned to (`display.colors`). None for numbers, tables and heatmaps, which
 * colour no series.
 */
export function seriesNames(
  spec: ChartSpec,
  rows: readonly Row[] | null | undefined,
  grain: TimeGrain | undefined,
): string[] {
  if (!rows?.length) return [];
  const { family } = CHART_KINDS[spec.type];
  if (family === "parts") return partsOf(spec, rows, grain).map((part) => part.name);
  if (family !== "cartesian") return [];
  return chartData(spec, rows, { time: grain !== undefined }).series.map((entry) => entry.name);
}

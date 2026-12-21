import {
  chooseChart as chooseSharedChart,
  mergeChart as mergeSharedChart,
  type DatasetShape,
} from "../../chart-rules";
import type { ChartSpec } from "./document";

export { axisFields, chartTypesFor } from "../../../charts/index";
export { valueColumns } from "../../chart-rules";
export type { DatasetShape };

/**
 * The chart rules the SDK uses too (decision 0015 §5), so an answer the
 * assistant made and one the end user edited with the card's controls are
 * drawn alike. Typed here as the analysis document's chart spec.
 */
export function chooseChart(
  query: Parameters<typeof chooseSharedChart>[0],
  hint?: Partial<ChartSpec>,
  shape?: DatasetShape,
): ChartSpec {
  return chooseSharedChart(query, hint, shape) as ChartSpec;
}

/** A chart with changes over it: display, table, labels and formats merge; the rest replace. */
export function mergeChart(current: ChartSpec, change: Partial<ChartSpec>): Partial<ChartSpec> {
  return mergeSharedChart(current, change) as Partial<ChartSpec>;
}

import {
  RiAreaChartLine,
  RiBarChartBoxLine,
  RiBarChartGroupedLine,
  RiBarChartHorizontalLine,
  RiDonutChartLine,
  RiFilter2Line,
  RiGridLine,
  RiHashtag,
  RiLayoutGridLine,
  RiLineChartLine,
  RiPieChartLine,
  RiTableLine,
  type RemixiconComponentType,
} from "@remixicon/react";
import { CHART_KINDS, type ChartKind } from "../../charts/kinds";
import type { ChartType } from "../../charts/types";
import { CartesianView } from "./cartesian";
import { HeatmapView } from "./heatmap";
import { KpiView } from "./kpi";
import { FunnelView, PieView } from "./parts";
import { PivotView, TableView } from "./tables";
import type { ChartView } from "./view";

/**
 * Each chart type's icon and view: the drawing half of a chart type,
 * beside its description in `charts/kinds.ts`. `AnswerChart` draws a spec by
 * looking its type up here; pickers show the icon and the kind's label.
 */
export const CHART_VIEWS: Readonly<
  Record<ChartType, { readonly icon: RemixiconComponentType; readonly View: ChartView }>
> = {
  kpi: { icon: RiHashtag, View: KpiView },
  line: { icon: RiLineChartLine, View: CartesianView },
  area: { icon: RiAreaChartLine, View: CartesianView },
  bar: { icon: RiBarChartBoxLine, View: CartesianView },
  "stacked-bar": { icon: RiBarChartGroupedLine, View: CartesianView },
  combo: { icon: RiBarChartHorizontalLine, View: CartesianView },
  pie: { icon: RiPieChartLine, View: PieView },
  donut: { icon: RiDonutChartLine, View: PieView },
  funnel: { icon: RiFilter2Line, View: FunnelView },
  heatmap: { icon: RiGridLine, View: HeatmapView },
  pivot: { icon: RiLayoutGridLine, View: PivotView },
  table: { icon: RiTableLine, View: TableView },
};

/** A chart type as pickers show it: the kind's label and hint, and its icon. */
export type ChartTypeMeta = Pick<ChartKind, "label" | "hint"> & {
  readonly icon: RemixiconComponentType;
};

export const CHART_TYPE_META = Object.fromEntries(
  Object.entries(CHART_VIEWS).map(([type, view]) => {
    const { label, hint } = CHART_KINDS[type as ChartType];
    return [type, { label, hint, icon: view.icon }];
  }),
) as Readonly<Record<ChartType, ChartTypeMeta>>;

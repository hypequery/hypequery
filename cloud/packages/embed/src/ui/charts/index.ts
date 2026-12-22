/**
 * Chart views: `AnswerChart` draws any chart spec from rows by its
 * type's view in `CHART_VIEWS`. The chart core with no React (types, kinds,
 * shape rules) is `../../charts`. See docs/charts.md.
 */
export * from "../../charts";
export { AnswerChart, CHART_HEIGHT } from "./answer-chart";
export { CHART_TYPE_META, CHART_VIEWS, type ChartTypeMeta } from "./registry";
export { ChartSkeleton } from "./skeleton";
export type { ChartInteractions, ChartView, ChartViewProps, ServerPaging } from "./view";
export {
  cartesianLayout,
  drawsSeparately,
  linesOf,
  measureGroups,
  previousOf,
  referenceValue,
  rightAxisOf,
  stackOf,
} from "./cartesian-layout";
export { cellPaint, columnRange, type CellPaint } from "./conditional";
export { kpiDeltas, type KpiDelta } from "./kpi";
export { chartData, chartSummary, MAX_SERIES, niceTicks, type Series } from "./data";
export { ChartFrame, colorOf, Legend, legendPosition, seriesColor } from "./frame";
export { partsOf } from "./parts";
export { AnswerTable, columnTotals, PivotTable, sortRows } from "./tables";
export * from "./export";
export { ExportMenu, ExportOptions } from "./export-menu";
export type { Row } from "../../protocol";
export { seriesNames } from "./series";
// AN-V3: funnel and retention results.
export { describeEventOperation, EventAnalysisView } from "./event-analysis";
export { EventFunnelView } from "./event-funnel";
export { RetentionView } from "./retention-heatmap";

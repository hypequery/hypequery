import type { ComponentType } from "react";
import type { TimeGrain } from "../../format";
import type { ChartSpec, Row, TableOptions } from "../../protocol";

/** What a viewer can do with a chart, where its host supports it. */
export type ChartInteractions = {
  /** Dragging across a time axis: the first and last periods picked, in order. */
  readonly onZoom?: (from: string, to: string) => void;
  /** Clicking a category: the field drawn along the axis, and the value clicked. */
  readonly onSelect?: (field: string, value: string) => void;
  /** A table's sort or column widths changed, where the host can keep them. */
  readonly onTableChange?: (table: TableOptions) => void;
  /**
   * A table or pivot whose rows are one page its host fetched: the
   * host pages, sorts and totals in the query, so nothing here is worked out
   * from the rows in hand.
   */
  readonly paging?: ServerPaging;
};

/** One page of a table or pivot, as the host's query returned it. */
export type ServerPaging = {
  /** The first row's position in the whole result. */
  readonly offset: number;
  readonly size: number;
  readonly hasMore: boolean;
  readonly sort?: NonNullable<TableOptions["sort"]> | undefined;
  readonly onPage: (offset: number) => void;
  readonly onSort: (sort: NonNullable<TableOptions["sort"]> | undefined) => void;
  /** A table's totals over every matching row. */
  readonly totals?: Row | null | undefined;
  /** A pivot's totals: per row (by the row field), per column (by the split) and overall. */
  readonly pivotTotals?:
    | {
        readonly rows: readonly Row[];
        readonly columns: readonly Row[];
        readonly grand: Row | null;
      }
    | undefined;
};

/**
 * What every chart view is given. A view draws one chart type (or a
 * family of them) from rows; it reads its type's options from `spec` and
 * offers only the interactions its kind allows (`charts/kinds.ts`).
 */
export type ChartViewProps = {
  readonly spec: ChartSpec;
  /** Never empty: `AnswerChart` says "No rows matched" itself. */
  readonly rows: readonly Row[];
  /** Read by assistive technology; the table view is the full alternative. */
  readonly title: string;
  /** The query's time grain, for period labels, gaps and partial periods. */
  readonly grain?: TimeGrain | undefined;
  /** The chart's height in pixels. */
  readonly height: number;
  /** In a titled tile: KPIs read compact and a lone one goes unnamed. */
  readonly compact: boolean;
} & ChartInteractions;

export type ChartView = ComponentType<ChartViewProps>;

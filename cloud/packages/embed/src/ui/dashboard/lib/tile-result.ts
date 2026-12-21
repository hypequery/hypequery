import type { AnalysisTile, ChartSpec } from "./document";

type Row = Readonly<Record<string, unknown>>;
type Grain = NonNullable<AnalysisTile["query"]["by"]>;

/** Where a page of rows sits in the whole result. */
export type ResultPage = {
  readonly limit: number;
  readonly offset: number;
  readonly hasMore: boolean;
};

export type PivotTotals = {
  /** Each row's totals: its axis value and the measures. */
  readonly rows: readonly Row[];
  /** Each column's totals, "Other" included. */
  readonly columns: readonly Row[];
  readonly grand: Row | null;
};

/**
 * A tile's numbers as the server ran it: the rows its chart needs, and
 * for tables and pivots the page and totals.
 */
export type TileResult = {
  readonly rows: readonly Row[];
  /** A table's or pivot's page. */
  readonly page?: ResultPage;
  /** A table's totals over every matching row. */
  readonly totals?: Row | null;
  readonly pivotTotals?: PivotTotals;
  /** The grain the rows use, when the tile's was too fine to draw. */
  readonly grain?: Grain;
  /** What the tile should say about how its rows were bounded. */
  readonly notes: readonly string[];
  /**
   * The chart the rows are drawn with, when the view changed it: the
   * dashboard's comparison draws each measure beside its earlier value (AN-V2).
   */
  readonly chart?: ChartSpec;
};

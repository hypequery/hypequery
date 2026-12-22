import type { z } from "zod";
import type { sharedConditionSchema } from "./document";

/** The filters a dashboard can share, as the live contract's datasets declare them. */

type SharedFilterOperator = z.infer<typeof sharedConditionSchema>["operator"];

/** A filter a dashboard can share, as one dataset declares it. */
export type DashboardFilterOption = {
  readonly name: string;
  readonly label: string;
  readonly operators: readonly SharedFilterOperator[];
  readonly type: "string" | "number" | "boolean" | "timestamp";
  /** The groupable dimension it compares, whose values the value list offers; null when none. */
  readonly field: string | null;
  /** It takes `like`, so the value list can search its values on the server. */
  readonly searchable?: boolean;
};

/** What one dataset offers a dashboard: its shared filters, and the filter that bounds time. */
export type DashboardDatasetFilters = {
  readonly dataset: string;
  /** A filter over a timestamp that takes `gte` and `lt`; null when the date range can't apply. */
  readonly dateFilter: string | null;
  /**
   * Per time field of the dataset's own (its time field, alternates), a filter
   * bounding it with `gte` and `lt`: what spans a period of a `timeKey` axis.
   */
  readonly timeFilters?: Readonly<Record<string, string>>;
  /** Every declared filter; the "+ Filter" menu leaves out timestamps, which the date range covers. */
  readonly filters: readonly DashboardFilterOption[];
  /** An unfiltered row count, which the value list shows per value; null when there is none. */
  readonly countMeasure: string | null;
};

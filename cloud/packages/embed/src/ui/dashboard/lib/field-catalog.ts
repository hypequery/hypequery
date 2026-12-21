import type { ChartSpec } from "./document";

/** A field the tile editor may offer, as the data model names it. */
export type CatalogField = {
  readonly name: string;
  readonly label: string;
  readonly description?: string;
};

export type CatalogMeasure = CatalogField & {
  /** How the measure's values read, e.g. US dollars. */
  readonly format?: NonNullable<ChartSpec["format"]>;
  /**
   * A related dataset's measure, through a relationship
   * (`customer.lifetimeValue`, RFC 0015). Core's calculations read only the
   * dataset's own measures, so it can't take its own filter, a window, a
   * shift or any other calculation. Absent on the dataset's own measures.
   */
  readonly joined?: boolean;
  /**
   * How a base measure aggregates (`sum`, `avg`, `argMax`…), from the live
   * contract; on a window or shift measure, how the base measure it wraps
   * does. Core accumulates only some (a running total of an average is
   * refused), filters most, and totals a measure over time only when it adds
   * up. Absent when the catalog doesn't say, and then nothing is held back
   * for it.
   */
  readonly aggregation?: string;
  /**
   * A measure that isn't a plain aggregation: `derived` (a formula over
   * others) or a time measure (`window`, `shift`). Core windows and filters
   * only base measures. Absent on base measures.
   */
  readonly kind?: string;
  /**
   * A derived measure computed from a window or shift measure: like one, it
   * can't be shifted, compared or regrouped per group. Absent otherwise.
   */
  readonly overTime?: true;
};

export type CatalogDimension = CatalogField & {
  /** The dimension's type in the contract, e.g. `string` or `timestamp`. */
  readonly type: string;
  /** Reached through a relationship (`customer.segment`). */
  readonly joined: boolean;
};

/**
 * An event dataset's model (RFC 0027), for funnel and retention tiles:
 * what chat's `run_event_analysis` is told about it.
 */
export type EventDatasetModel = {
  /** Whose events: the dimension a funnel or retention counts distinct values of. */
  readonly entity: string;
  /** The dimension naming each event, when the dataset declares one. */
  readonly event?: string;
  /** The time field, which every operation bounds with one date range. */
  readonly time: string;
  /** Dimensions a step may compare or a breakdown split by: filterable, not the time field or entity. */
  readonly properties: readonly string[];
};

/** What a tile on one dataset may use, from the live contract (the app) or the permission set (embed). */
export type DashboardDatasetFields = {
  readonly dataset: string;
  readonly label: string;
  readonly description?: string;
  readonly measures: readonly CatalogMeasure[];
  readonly dimensions: readonly CatalogDimension[];
  /** Declared filter names, which a tile's own filters may use. */
  readonly filters: readonly string[];
  /** The dataset has a time field, so a tile may group by a time grain. */
  readonly timeField: boolean;
  /**
   * The dataset's named segments (contract 3), which a tile may hold to:
   * absent when it declares none.
   */
  readonly segments?: readonly CatalogField[];
  /**
   * The time axes a tile may group by (`timeKey`, RFC 0029): the time field
   * first, then its alternates. Absent when the dataset has no alternates,
   * as there is nothing to choose.
   */
  readonly timeKeys?: readonly CatalogField[];
  /** The dataset declares events, so it takes funnel and retention tiles. */
  readonly events?: EventDatasetModel;
};

/**
 * Aggregations that return one row's value, e.g. a unit's latest headcount
 * (`argMax`). Over several groups at once they still return one row's value,
 * so the rest of a ranking can't be pooled into "Other" with them: it would
 * read as everyone else and be one of them.
 */
const ONE_ROW_AGGREGATIONS: ReadonlySet<string> = new Set(["argMax", "argMin"]);

/** A dataset's measures that read one row's value (`ONE_ROW_AGGREGATIONS`), windows of them included. */
export function oneRowMeasures(fields: DashboardDatasetFields | undefined): ReadonlySet<string> {
  return new Set(
    (fields?.measures ?? [])
      .filter((measure) => measure.aggregation && ONE_ROW_AGGREGATIONS.has(measure.aggregation))
      .map((measure) => measure.name),
  );
}

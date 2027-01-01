import {
  budgetOf,
  CHART_KINDS,
  defaultPageSize,
  MAX_TABLE_ROWS,
  OTHER,
  resultFields,
  type ChartBudget,
} from "@hypequery/embed/internal/charts";
import { shortFailureMessage } from "@/lib/request-logs/failure-explanations";
import type { AnalysisTile, ChartSpec, QueryFilter, TileFilter } from "@/lib/analyses/document";
import { comparisonFilter } from "@/lib/analyses/filters";
import type { QueryOutcome } from "@/lib/analyses/run-query";
import type { PivotTotals, TileResult } from "@hypequery/embed/internal/dashboard-lib/tile-result";
import {
  applyQueryTransforms,
  firstRowsNote,
  transformExecutionQuery,
  transformedFromFirstRows,
  transformResultFields,
} from "@hypequery/embed/internal/dashboard-lib/transforms";
import type { DashboardDatasetFilters } from "./tile-query";
import { fittingGrain, GRAINS, periodSpan } from "./tile-periods";
import { absent, additiveOf, compareValues, MAX_PAGE, transformedPivot } from "./tile-pivot";

/**
 * Runs a dashboard tile on the server, asking ClickHouse the questions the
 * chart needs instead of fetching rows and working them out in the browser:
 *
 * - a table gets one page, sorted and paged in the query, with totals from an
 *   aggregate query;
 * - categories and splits are ranked in the query, and the rest become an
 *   exact "Other" from a `notIn` query (or, where the field can't be
 *   filtered, the total minus the top for measures that add up);
 * - a line over time steps its grain up until its periods fit;
 * - a pivot pages its rows, ranks its columns, and totals by query;
 * - a tile with Core calculations, `limitBy` or `other` runs as saved, in one
 *   query: its columns, kept rows and "Other" are the semantic layer's.
 *
 * Every query goes through `run`, the member's gateway path, so the
 * member's access, limits and request logs apply as for any answer.
 */

export { OTHER };

export type Row = Readonly<Record<string, unknown>>;
type TileQuery = AnalysisTile["query"];
export type Grain = NonNullable<TileQuery["by"]>;
type Order = NonNullable<TileQuery["orderBy"]>[number];

/** A tile query with the paging the gateway takes on top. */
export type RuntimeQuery = TileQuery & { readonly offset?: number };
export type TileRunQuery = (
  dataset: string,
  query: RuntimeQuery,
  /** Aborts the query; without one, the runner's own request decides. */
  signal?: AbortSignal,
) => Promise<QueryOutcome>;

/** What the viewer asks of a tile beyond its saved query: a table page and sort. */
export type TileRequest = {
  readonly page?: { readonly offset: number; readonly limit: number };
  readonly sort?: { readonly field: string; readonly direction: "asc" | "desc" };
};

export type { PivotTotals, TileResult };

export class TileQueryError extends Error {
  constructor(
    message: string,
    readonly status: number,
    /** Core's failure category, when the semantic layer refused the query. */
    readonly category?: QueryFailureCategory,
    /** The gateway request that failed, to find in Logs. */
    readonly requestId?: string,
    /** Its stable failure code. */
    readonly code?: string,
    /** The gateway had no concurrency slot free: another try soon may run. */
    readonly busy?: true,
  ) {
    super(message);
  }
}

type QueryFailureCategory = Extract<QueryOutcome, { ok: false }>["category"];

/** The most values a membership filter lists. */
const MAX_MEMBERS = 101;

export type TilePlan = {
  readonly tile: AnalysisTile;
  readonly chart: ChartSpec;
  /** The tile's query with the dashboard's filters and date range applied (`tileQuery`). */
  readonly base: TileQuery;
  readonly catalog: DashboardDatasetFilters | undefined;
  /** Dimensions holding dates or timestamps. */
  readonly timeFields: ReadonlySet<string>;
  /** The date range the view applies, as instants; null when none bounds the tile. */
  readonly range: { readonly from: string; readonly to: string } | null;
  readonly request: TileRequest;
  readonly run: TileRunQuery;
  /** Aborts every query the tile runs. */
  readonly signal?: AbortSignal;
  /**
   * Measures that read one row's value (`argMax`, `argMin`; `oneRowMeasures`):
   * "Other" leaves them out, since pooled over the rest they'd read one of them.
   */
  readonly oneRow?: ReadonlySet<string>;
};

// ---------------------------------------------------------------------------
// Query building

/** A filter `field IN (values)` or `NOT IN`, by the filter that reads the field; null when none can. */
export function membership(
  catalog: DashboardDatasetFilters | undefined,
  field: string,
  values: readonly unknown[],
  negate: boolean,
): TileFilter | null {
  const operator = negate ? "notIn" : "in";
  const option = catalog?.filters.find(
    (item) => (item.field === field || item.name === field) && item.operators.includes(operator),
  );
  const name = option?.name ?? null;
  if (!name) return null;
  const listed = values.filter(
    (value): value is string | number | boolean =>
      typeof value === "string" || typeof value === "number" || typeof value === "boolean",
  );
  // Past this, `in` and `notIn` lists get unwieldy; no budget asks for more.
  if (!listed.length || listed.length > MAX_MEMBERS) return null;
  return comparisonFilter(name, operator, listed);
}

/**
 * The base query narrowed to some of its axis fields (`period` keeps the
 * grain), with other measures, extra filters, an order and a page.
 */
export function project(
  base: TileQuery,
  fields: readonly string[],
  measures: readonly string[],
  options: {
    readonly filters?: readonly (QueryFilter | null)[];
    readonly orderBy?: readonly Order[];
    readonly limit?: number;
    readonly offset?: number;
    readonly by?: Grain;
  } = {},
): RuntimeQuery {
  const dimensions = fields.filter((field) => field !== "period");
  // Appended, never merged into a group: filters are AND-ed, so the tile's own keep their meaning.
  const filters = [
    ...(base.filters ?? []),
    ...(options.filters ?? []).filter(Boolean),
  ] as QueryFilter[];
  const by = fields.includes("period") ? (options.by ?? base.by) : undefined;
  // Conditions on measures hold only at the tile's own grouping: the same
  // dimensions at the same grain. A stepped grain (day to week) is another
  // grouping, where a threshold meant for daily values would filter weekly totals.
  const baseDimensions = base.dimensions ?? [];
  const sameGroups =
    by === base.by &&
    baseDimensions.length === dimensions.length &&
    baseDimensions.every((field) => dimensions.includes(field));
  const having = sameGroups && base.having?.length ? base.having : undefined;
  // Every condition applies, so every helper at this grouping keeps the same
  // groups; Core requires a condition's measure to be selected.
  const selected = having
    ? [...new Set([...measures, ...having.map((condition) => condition.measure)])]
    : measures;
  return {
    ...(dimensions.length ? { dimensions } : {}),
    ...(selected.length ? { measures: [...selected] } : {}),
    ...(having ? { having: [...having] } : {}),
    ...(filters.length ? { filters } : {}),
    // Segments narrow every helper query as filters do; the time key and fill go with the grain.
    ...(base.segments?.length ? { segments: [...base.segments] } : {}),
    ...(options.orderBy?.length ? { orderBy: [...options.orderBy] } : {}),
    ...(by ? { by } : {}),
    ...(base.timeKey ? { timeKey: base.timeKey } : {}),
    ...(by && base.fill ? { fill: base.fill } : {}),
    ...(base.timezone ? { timezone: base.timezone } : {}),
    ...(options.limit !== undefined ? { limit: Math.max(1, Math.min(10_000, options.limit)) } : {}),
    ...(options.offset ? { offset: options.offset } : {}),
  };
}

/**
 * Failures whose own message is Core's generic sentence ("The invocation
 * budget was exceeded."): a tile says what happened and what to do instead.
 * Others (an unknown field, a refused filter) keep their specific message.
 */
const GENERIC_FAILURES: ReadonlySet<string> = new Set([
  "budget-exceeded",
  "executor-unavailable",
  "executor-failed",
  "output-invalid",
]);

async function rowsOf(plan: TilePlan, query: RuntimeQuery) {
  const outcome = await plan.run(plan.tile.dataset, query, plan.signal);
  if (!outcome.ok)
    throw new TileQueryError(
      outcome.category && GENERIC_FAILURES.has(outcome.category)
        ? shortFailureMessage(outcome.code, outcome.category, outcome.message)
        : outcome.message,
      outcome.status,
      outcome.category,
      outcome.requestId,
      outcome.code,
      outcome.busy,
    );
  return { rows: outcome.rows as readonly Row[], page: outcome.page };
}

/** Rows asked for with one extra, so a full page says whether more matched. */
async function rowsAndMore(plan: TilePlan, query: RuntimeQuery, limit: number) {
  const { rows } = await rowsOf(plan, { ...query, limit: limit + 1 });
  return { rows: rows.slice(0, limit), more: rows.length > limit };
}

const valuesOf = (rows: readonly Row[], field: string) => rows.map((row) => row[field]);

/** The measures "Other" can pool over the rest: all but those that read one row's value. */
const pooled = (plan: TilePlan, measures: readonly string[]) =>
  measures.filter((measure) => !plan.oneRow?.has(measure));

/**
 * "Other" for an axis that can't be filtered: the total minus the top rows,
 * for the measures that add up; the others are left blank.
 */
async function remainderByTotal(
  plan: TilePlan,
  top: readonly Row[],
  measures: readonly string[],
): Promise<Row | null> {
  const additive = additiveOf(plan.chart, measures);
  if (!additive.length) return null;
  const { rows } = await rowsOf(plan, project(plan.base, [], additive));
  const total = rows[0];
  if (!total) return null;
  return Object.fromEntries(
    additive.map((measure) => [
      measure,
      Number(total[measure] ?? 0) - top.reduce((sum, row) => sum + Number(row[measure] ?? 0), 0),
    ]),
  );
}

// ---------------------------------------------------------------------------
// Time

/**
 * Runs an over-time query, stepping the grain up until its periods fit the
 * budget: by the date range when one bounds it, else by asking for one
 * period more than fits and stepping when they don't.
 */
async function overTime(
  plan: TilePlan,
  build: (grain: Grain) => RuntimeQuery,
  points: number,
  perPeriod = 1,
): Promise<{ rows: readonly Row[]; grain: Grain; stepped: boolean; capped: boolean }> {
  const asked = plan.base.by ?? "day";
  // The gateway groups by day at the finest, so a minute or hour tile starts there.
  let grain = fittingGrain(plan.range, GRAINS.includes(asked) ? asked : "day", points);
  for (;;) {
    const limit = points * perPeriod;
    const { rows, more } = await rowsAndMore(plan, build(grain), limit);
    const next = GRAINS[GRAINS.indexOf(grain) + 1];
    if (!more || !next) return { rows, grain, stepped: grain !== asked, capped: more };
    grain = next;
  }
}

const GRAIN_WORD: Readonly<Record<Grain, string>> = {
  minute: "minutes",
  hour: "hours",
  day: "days",
  week: "weeks",
  month: "months",
  quarter: "quarters",
  year: "years",
};

/**
 * A note about a grain the runner changed, saying so when the tile's having
 * conditions were left out with it (`project` keeps them only at the tile's grain).
 */
/**
 * A coarser grain than asked shows on the axis itself, so it needs no note;
 * only conditions it dropped do, since they change the numbers.
 */
function grainNote(note: string, base: TileQuery): string[] {
  if (!base.having?.length || !base.by) return [];
  return [`${note}; conditions on measures apply only by ${base.by}, so they're not applied.`];
}

// ---------------------------------------------------------------------------
// Charts

function orderFor(chart: ChartSpec, x: string, measure: string): Order {
  const order = chart.display?.order;
  if (order === "label") return { field: x, direction: "asc" };
  return { field: measure, direction: order === "value-asc" ? "asc" : "desc" };
}

/** Rows in the order `ranked` lists their value of `field`; what it doesn't list, e.g. "Other", last. */
function inOrderOf(ranked: readonly Row[], field: string, rows: readonly Row[]): Row[] {
  const rank = new Map(ranked.map((row, index) => [String(row[field]), index]));
  const at = (row: Row) => rank.get(String(row[field])) ?? rank.size;
  return [...rows].sort((a, b) => at(a) - at(b));
}

/**
 * Categories along x, optionally split by `series`: the top of each by the
 * first measure, the rest as exact "Other" rows (x, series, or both).
 */
async function ranked(
  plan: TilePlan,
  x: string,
  series: string | undefined,
  limits: {
    readonly x: number;
    readonly series: number;
    readonly other: boolean;
    /** The tile's own top-N cut ("Top 5 units"), which needs no note that more matched. */
    readonly own?: boolean;
  },
): Promise<TileResult> {
  const { base, chart, catalog } = plan;
  const measures = base.measures ?? [];
  const first = measures[0]!;
  const notes: string[] = [];

  if (!series) {
    // "Top 5 by orders" keeps those five however the chart then puts them in order.
    const asked = limits.own
      ? base.orderBy?.filter((order) => order.field === x || measures.includes(order.field))
      : undefined;
    const { rows, more } = await rowsAndMore(
      plan,
      project(base, [x], measures, {
        orderBy: asked?.length ? asked : [orderFor(chart, x, first)],
      }),
      limits.x,
    );
    if (!more) return { rows, notes };
    if (base.having?.length)
      return {
        rows,
        notes: [`The first ${limits.x}; more matched.`],
      };
    const rested = pooled(plan, measures);
    if (!limits.other || !rested.length)
      return {
        rows,
        notes:
          limits.own && base.limit! <= limits.x ? [] : [`The first ${limits.x}; more matched.`],
      };
    const rest = membership(catalog, x, valuesOf(rows, x), true);
    const other = rest
      ? (await rowsOf(plan, project(base, [], rested, { filters: [rest] }))).rows[0]
      : await remainderByTotal(plan, rows, rested);
    if (!other) {
      notes.push(`Top ${limits.x}; the rest can't be summed for these measures.`);
      return { rows, notes };
    }
    return { rows: [...rows, { ...other, [x]: OTHER }], notes };
  }

  if (base.having?.length) {
    const { rows, more } = await rowsAndMore(
      plan,
      project(base, [x, series], measures, { orderBy: [orderFor(chart, x, first)] }),
      limits.x * limits.series,
    );
    return {
      rows,
      notes: more ? [`The first ${limits.x * limits.series}; more matched.`] : [],
    };
  }

  // Both axes ranked by the first measure, each across the other.
  const [xs, ss] = await Promise.all([
    rowsAndMore(
      plan,
      project(base, [x], [first], { orderBy: [orderFor(chart, x, first)] }),
      limits.x,
    ),
    rowsAndMore(
      plan,
      project(base, [series], [first], { orderBy: [{ field: first, direction: "desc" }] }),
      limits.series,
    ),
  ]);
  const xIn = xs.more ? membership(catalog, x, valuesOf(xs.rows, x), false) : null;
  const sIn = ss.more ? membership(catalog, series, valuesOf(ss.rows, series), false) : null;
  const xOut = xs.more ? membership(catalog, x, valuesOf(xs.rows, x), true) : null;
  const sOut = ss.more ? membership(catalog, series, valuesOf(ss.rows, series), true) : null;
  if ((xs.more && !xIn) || (ss.more && !sIn)) {
    // An axis that can't be filtered: the first rows, said so.
    const { rows, more } = await rowsAndMore(
      plan,
      project(base, [x, series], measures, { orderBy: [orderFor(chart, x, first)] }),
      limits.x * limits.series,
    );
    return { rows, notes: more ? ["The first rows only; more matched."] : [] };
  }
  const cap = limits.x * limits.series + 1;
  const rested = pooled(plan, measures);
  const other = limits.other && rested.length > 0;
  const runs: Promise<readonly Row[]>[] = [
    rowsOf(plan, project(base, [x, series], measures, { filters: [xIn, sIn], limit: cap })).then(
      (result) => result.rows,
    ),
  ];
  if (ss.more && other)
    runs.push(
      rowsOf(plan, project(base, [x], rested, { filters: [xIn, sOut], limit: cap })).then(
        (result) => result.rows.map((row) => ({ ...row, [series]: OTHER })),
      ),
    );
  if (xs.more && other)
    runs.push(
      rowsOf(plan, project(base, [series], rested, { filters: [xOut, sIn], limit: cap })).then(
        (result) => result.rows.map((row) => ({ ...row, [x]: OTHER })),
      ),
    );
  if (xs.more && ss.more && other)
    runs.push(
      rowsOf(plan, project(base, [], rested, { filters: [xOut, sOut] })).then((result) =>
        result.rows.map((row) => ({ ...row, [x]: OTHER, [series]: OTHER })),
      ),
    );
  // The chart draws split categories as they come, so they come as ranked.
  return { rows: inOrderOf(xs.rows, x, (await Promise.all(runs)).flat()), notes };
}

/** A chart over time, optionally split: the split ranked, the grain stepped to fit. */
async function timeline(
  plan: TilePlan,
  series: string | undefined,
  budget: ChartBudget,
): Promise<TileResult> {
  const { base, catalog } = plan;
  const measures = base.measures ?? [];
  const first = measures[0]!;
  const points = budget.points ?? 500;
  const notes: string[] = [];
  let filters: (TileFilter | null)[] = [];
  let otherOf: TileFilter | null = null;
  let splits = 1;
  if (series) {
    const ss = await rowsAndMore(
      plan,
      project(base, [series], [first], { orderBy: [{ field: first, direction: "desc" }] }),
      budget.series ?? 6,
    );
    splits = ss.rows.length + 1;
    if (ss.more) {
      filters = [membership(catalog, series, valuesOf(ss.rows, series), false)];
      otherOf =
        base.having?.length || !pooled(plan, measures).length
          ? null
          : membership(catalog, series, valuesOf(ss.rows, series), true);
      if (!filters[0]) notes.push("The split's field can't be filtered: the largest values only.");
    }
  }
  const fields = series ? ["period", series] : ["period"];
  const result = await overTime(
    plan,
    (by) =>
      project(base, fields, measures, {
        filters,
        by,
        orderBy: [{ field: "period", direction: "asc" }],
      }),
    points,
    splits,
  );
  let rows = result.rows;
  if (series && otherOf) {
    const rest = await rowsOf(
      plan,
      project(base, ["period"], pooled(plan, measures), {
        filters: [otherOf],
        by: result.grain,
        limit: points + 1,
      }),
    );
    rows = [...rows, ...rest.rows.map((row) => ({ ...row, [series]: OTHER }))];
  }
  const asked = plan.base.by ?? "day";
  if (!GRAINS.includes(asked) && result.grain === "day")
    notes.push(...grainNote(`By day: dashboards group by day at the finest`, base));
  else if (result.stepped)
    notes.push(
      ...grainNote(
        `By ${result.grain}: too many ${GRAIN_WORD[GRAINS.includes(asked) ? asked : "day"]} to draw`,
        base,
      ),
    );
  if (result.capped) notes.push(`The first ${points} periods; more matched.`);
  return { rows, grain: result.grain, notes };
}

// ---------------------------------------------------------------------------
// Tables and pivots

async function table(plan: TilePlan): Promise<TileResult> {
  const { base, chart, request } = plan;
  const measures = base.measures ?? [];
  const fields = resultFields(base);
  const size = Math.min(
    MAX_PAGE,
    Math.max(1, request.page?.limit ?? chart.table?.pageSize ?? defaultPageSize(chart.type)),
  );
  const ceiling = Math.min(MAX_TABLE_ROWS, base.limit ?? MAX_TABLE_ROWS);
  const offset = Math.min(Math.max(0, request.page?.offset ?? 0), Math.max(0, ceiling - 1));
  if (request.sort && !fields.includes(request.sort.field))
    throw new TileQueryError(`Can't sort by "${request.sort.field}": it isn't a column.`, 400);
  const sort = request.sort ?? chart.table?.sort;
  const chosen = sort && fields.includes(sort.field) ? [sort] : (base.orderBy ?? []);
  // Pages need a total order: the grouped fields break ties, and order a table with no sort,
  // or a page could repeat or skip rows.
  const grouped = fields.filter((field) => !measures.includes(field));
  const orderBy = [
    ...chosen,
    ...grouped
      .filter((field) => !chosen.some((order) => order.field === field))
      .map((field) => ({ field, direction: "asc" as const })),
  ];
  const limit = Math.max(1, Math.min(size, ceiling - offset));
  const { rows, more } = await rowsAndMore(plan, { ...base, orderBy, limit, offset }, limit);
  // Only measures that add up get a total, as on the client (`columnTotals`): recomputing an
  // argMax over every row returns one row's value (a headcount of 17, not 3,112), and an
  // average's grand value isn't the total of its rows. Without the model's list, every measure.
  const totalled = chart.additive ? additiveOf(chart, measures) : measures;
  const wantsTotals = chart.table?.totals && chart.table.totals !== "none" && totalled.length > 0;
  const totals =
    wantsTotals && !base.having?.length
      ? ((await rowsOf(plan, project(base, [], totalled))).rows[0] ?? null)
      : undefined;
  const notes: string[] =
    more && offset + limit >= ceiling && ceiling === MAX_TABLE_ROWS
      ? [
          `Tables page through the first ${MAX_TABLE_ROWS.toLocaleString("en")} rows; download for the rest.`,
        ]
      : [];
  if (totals && totalled.length < measures.length)
    notes.push("The total row adds up only the measures that sum; the others have no total.");
  return {
    rows,
    page: { offset, limit: size, hasMore: more && offset + limit < ceiling },
    ...(totals !== undefined ? { totals } : {}),
    notes,
  };
}

const ONLY_SUMS_TOTAL = "Totals are shown only for measures that add up.";

async function pivot(plan: TilePlan, budget: ChartBudget): Promise<TileResult> {
  const { base, chart, catalog, request } = plan;
  const measures = base.measures ?? [];
  const first = measures[0];
  const x = chart.x;
  const series = chart.series;
  if (!x || !first) return table(plan);
  const size = Math.min(
    MAX_PAGE,
    request.page?.limit ?? chart.table?.pageSize ?? budget.pageSize ?? defaultPageSize("pivot"),
  );
  const offset = Math.min(Math.max(0, request.page?.offset ?? 0), MAX_TABLE_ROWS - 1);
  // Columns across the top are ranked while the rows page: neither needs the other.
  const columns = new AbortController();
  const ranking =
    series && series !== "period"
      ? rowsAndMore(
          {
            ...plan,
            signal: plan.signal ? AbortSignal.any([plan.signal, columns.signal]) : columns.signal,
          },
          project(base, [series], [first], { orderBy: [{ field: first, direction: "desc" }] }),
          budget.columns ?? 40,
        )
      : null;
  // Don't leave it unhandled if the rows' page fails first.
  ranking?.catch(() => undefined);
  // Rows down the side: a page of the row field's values; when they fail, so does the pivot.
  const rowsPage = await rowsAndMore(
    plan,
    project(base, [x], [first], {
      orderBy: [{ field: x, direction: "asc" }],
      offset,
    }),
    size,
  ).catch((error: unknown) => {
    columns.abort();
    throw error;
  });
  const page = { offset, limit: size, hasMore: rowsPage.more };
  const wantsTotals = Boolean(chart.table?.totals && chart.table.totals !== "none");
  // Row, column and grand totals recompute the measure; that is only a total if it adds up.
  const sums = !chart.additive || additiveOf(chart, measures).length === measures.length;
  const withTotals = wantsTotals && !base.having?.length && sums;
  if (!series) {
    // One column: the page itself, with every measure. Its total covers every row, not the page's.
    const [cells, grand] = await Promise.all([
      rowsOf(
        plan,
        project(base, [x], measures, { orderBy: [{ field: x, direction: "asc" }], offset }),
      ),
      withTotals ? rowsOf(plan, project(base, [], measures)) : null,
    ]);
    return {
      rows: cells.rows.slice(0, size),
      page,
      ...(withTotals
        ? { pivotTotals: { rows: [], columns: [], grand: grand?.rows[0] ?? null } }
        : {}),
      notes: wantsTotals && !sums ? [ONLY_SUMS_TOTAL] : [],
    };
  }
  // The page's rows, as a filter: their values, or for periods the time they span.
  const whole = offset === 0 && !rowsPage.more;
  const member = whole ? null : membership(catalog, x, valuesOf(rowsPage.rows, x), false);
  const xIn: TileFilter[] | null = whole
    ? []
    : x === "period"
      ? periodSpan(catalog, valuesOf(rowsPage.rows, x), base.by ?? "day", base.timeKey)
      : member && [member];
  if (!xIn) {
    columns.abort();
    throw new TileQueryError(`The pivot's rows need "${x}" to be filterable to page.`, 422);
  }
  // Only the page's rows, whatever a span's edges let through.
  const onPage = new Set(valuesOf(rowsPage.rows, x).map(String));
  const keep = (rows: readonly Row[]) => rows.filter((row) => onPage.has(String(row[x])));
  // Columns across the top: ranked, or periods at a grain that fits.
  const notes: string[] = [];
  if (wantsTotals && !sums) notes.push(ONLY_SUMS_TOTAL);
  let grain: Grain | undefined;
  let sIn: TileFilter | null = null;
  let sOut: TileFilter | null = null;
  let columnsMore = false;
  if (series === "period") {
    grain = fittingGrain(plan.range, base.by ?? "day", budget.columns ?? 40);
    if (grain !== (base.by ?? "day"))
      notes.push(...grainNote(`Columns by ${grain}: too many to show`, base));
  } else {
    const cols = await ranking!;
    columnsMore = cols.more;
    if (cols.more) {
      sIn = membership(catalog, series, valuesOf(cols.rows, series), false);
      sOut =
        base.having?.length || !pooled(plan, measures).length
          ? null
          : membership(catalog, series, valuesOf(cols.rows, series), true);
      if (!sIn) notes.push("The columns' field can't be filtered: the first columns only.");
    }
  }
  const by = grain ? { by: grain } : {};
  const cap = size * ((budget.columns ?? 40) + 1) + 1;
  const runs = await Promise.all([
    rowsOf(
      plan,
      project(base, [x, series], measures, { filters: [...xIn, sIn], limit: cap, ...by }),
    ),
    columnsMore && sOut
      ? rowsOf(
          plan,
          project(base, [x], pooled(plan, measures), {
            filters: [...xIn, sOut],
            limit: size + 1,
            ...by,
          }),
        )
      : null,
    withTotals
      ? rowsOf(plan, project(base, [x], measures, { filters: xIn, limit: size + 1, ...by }))
      : null,
    withTotals
      ? rowsOf(plan, project(base, [series], measures, { filters: [sIn], limit: cap, ...by }))
      : null,
    withTotals && columnsMore && sOut
      ? rowsOf(plan, project(base, [], measures, { filters: [sOut] }))
      : null,
    withTotals ? rowsOf(plan, project(base, [], measures)) : null,
  ]);
  const [cells, otherColumn, rowTotals, columnTotals, otherTotal, grand] = runs;
  return {
    rows: inOrderOf(rowsPage.rows, x, [
      ...keep(cells!.rows),
      ...keep(otherColumn?.rows ?? []).map((row) => ({ ...row, [series]: OTHER })),
    ]),
    page,
    ...(grain ? { grain } : {}),
    ...(withTotals
      ? {
          pivotTotals: {
            rows: keep(rowTotals?.rows ?? []),
            columns: [
              ...(columnTotals?.rows ?? []),
              ...(otherTotal?.rows ?? []).map((row) => ({ ...row, [series]: OTHER })),
            ],
            grand: grand?.rows[0] ?? null,
          },
        }
      : {}),
    notes,
  };
}

// ---------------------------------------------------------------------------

/** Whether the tile's query has Core calculations, `limitBy` or `other`: its rows are its own. */
const calculatedQuery = (query: TileQuery) =>
  Boolean(query.calculations?.length) || query.limitBy !== undefined || query.other !== undefined;

/**
 * Transforms need the same complete, bounded input in every surface, and a
 * query with calculations, `limitBy` or `other` is exact only as saved: the
 * runner's ranking and "Other" queries would rewrite it. Fetch it once,
 * transform it, then page tables and pivots locally.
 */
async function transformed(plan: TilePlan): Promise<TileResult> {
  const { base, chart, request } = plan;
  const ceiling = Math.min(MAX_TABLE_ROWS, base.limit ?? MAX_TABLE_ROWS);
  const outcome = await rowsOf(plan, { ...transformExecutionQuery(base), limit: ceiling });
  let rows = [...applyQueryTransforms(outcome.rows, base.transforms)];
  const firstRows = transformedFromFirstRows(base, outcome.rows.length, outcome.page);
  const notes =
    firstRows !== null
      ? [firstRowsNote(firstRows)]
      : // Only the system's cap is news: a tile's own limit (its Top 5) is what was asked for.
        outcome.page?.hasMore && ceiling === MAX_TABLE_ROWS
        ? [`The first ${ceiling.toLocaleString("en")} rows; more matched.`]
        : [];
  const kind = CHART_KINDS[chart.type] ?? CHART_KINDS.table;
  // Its periods' grain: a compared chart over a long range reads by a coarser one than saved.
  const grain = base.by ? { grain: base.by } : {};
  if (kind.family !== "table") return { rows, ...grain, notes };
  if (chart.type === "pivot" && chart.x) return transformedPivot(plan, rows, notes);

  const sort = request.sort ?? chart.table?.sort;
  if (sort) {
    if (!transformResultFields(base).includes(sort.field))
      throw new TileQueryError(`Can't sort by "${sort.field}": it isn't a column.`, 400);
    const direction = sort.direction === "asc" ? 1 : -1;
    rows = rows
      .map((row, index) => ({ row, index, value: row[sort.field] }))
      .sort((left, right) => {
        if (absent(left.value) || absent(right.value))
          return (
            Number(absent(left.value)) - Number(absent(right.value)) || left.index - right.index
          );
        return compareValues(left.value, right.value) * direction || left.index - right.index;
      })
      .map(({ row }) => row);
  }
  const size = Math.min(
    MAX_PAGE,
    Math.max(1, request.page?.limit ?? chart.table?.pageSize ?? defaultPageSize(chart.type)),
  );
  const offset = Math.min(Math.max(0, request.page?.offset ?? 0), Math.max(0, rows.length - 1));
  return {
    rows: rows.slice(offset, offset + size),
    page: { offset, limit: size, hasMore: offset + size < rows.length },
    notes,
  };
}

// ---------------------------------------------------------------------------

/** The most categories a chart's own cut may draw (`ownTop`). */
const MAX_TOP = 50;

/** Runs a tile as its chart kind needs, within that kind's budget. */
export async function runTile(plan: TilePlan): Promise<TileResult> {
  const { chart, base } = plan;
  if (base.transforms?.length || calculatedQuery(base)) return transformed(plan);
  const kind = CHART_KINDS[chart.type] ?? CHART_KINDS.table;
  const budget = budgetOf(chart.type, chart.display?.topN);
  const measures = base.measures ?? [];
  if (kind.family === "table") return chart.type === "pivot" ? pivot(plan, budget) : table(plan);
  if (kind.family === "number" || !measures.length || !chart.x) {
    const { rows } = await rowsOf(plan, { ...base, limit: Math.min(base.limit ?? 100, 100) });
    return { rows, notes: [] };
  }
  const x = chart.x;
  const series =
    kind.encoding.split && chart.series && chart.series !== x ? chart.series : undefined;
  if (x === "period") return timeline(plan, series, budget);
  if (plan.timeFields.has(x)) {
    // A date field without a grain: its first dates in order.
    const points = budget.points ?? 500;
    const { rows, more } = await rowsAndMore(
      plan,
      project(base, series ? [x, series] : [x], measures, {
        orderBy: [{ field: x, direction: "asc" }],
      }),
      points,
    );
    return { rows, notes: more ? [`The first ${points} dates; more matched.`] : [] };
  }
  if (chart.type === "heatmap")
    return ranked(plan, x, series, {
      x: budget.columns ?? 60,
      series: budget.categories ?? 40,
      other: true,
    });
  // A tile saved as "the top 10" keeps its own cut, without an "Other".
  // Without a split the chart's budget is that cut already (`ownTop`); with one, a limit
  // past the budget counts rows, not categories.
  const categories = budget.categories ?? 15;
  const own =
    base.limit !== undefined &&
    (series ? base.limit < categories : Math.min(base.limit, MAX_TOP) <= categories);
  return ranked(plan, x, series, {
    x: own ? Math.min(base.limit!, MAX_TOP) : categories,
    series: budget.series ?? 6,
    own,
    // A funnel's steps are its own: no "Other" step.
    other: chart.type !== "funnel" && !own,
  });
}

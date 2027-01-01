import { isTimeCalculation } from "./calculation-draft";
import { oneRowMeasures, type DashboardDatasetFields } from "../lib/field-catalog";
import { isTimezoneName } from "../lib/timezone";
import {
  limitGroups,
  measureColumns,
  plainMeasures,
  type Having,
  type TileDraft,
} from "./tile-draft";

/**
 * What the tile editor's result controls read from a draft and write
 * back to it: Top N values (with the rest as "Other", or as a sort and row
 * limit), Top N per group, and conditions on measure results. The query
 * shapes are chat's (`lib/analyses/query-patterns.ts`).
 */

type Direction = "asc" | "desc";

/** Core's caps: "Other" keeps at most this many values; a tile at most this many rows. */
export const MAX_OTHER = 1000;
/** The most categories a chart's own count (`display.topN`) may ask for. */
export const MAX_SHOWN = 50;
export const MAX_OTHER_LABEL = 64;
export const MAX_HAVING = 20;

/**
 * "Top 5 plans by revenue": the query's `other` bucket when `other` is set,
 * else a sort on the measure, highest first, and a row limit over one group.
 */
export type TopValues = {
  readonly n: number;
  readonly dimension: string;
  readonly measure: string;
  /** The rest group as one row, `label` ("Other" when unsaid). */
  readonly other: boolean;
  /** The chart's own count of categories (`display.topN`), not the query's. */
  readonly shown?: true;
  readonly label?: string;
};

/** "Top 3 countries per month": `limitBy` on the groups, ranked by `field`. */
export type TopPerGroup = {
  readonly n: number;
  readonly by: readonly string[];
  /** The value each group's rows are ranked by; null until one is picked. */
  readonly field: string | null;
  readonly direction: Direction;
};

/** A row limit keeps the top values only over one group and no grain: otherwise it cuts rows, not values. */
export const plainTopAllowed = (draft: TileDraft) => !draft.by && draft.dimensions.length === 1;

/** The draft's Top N values, if it has them. */
export function topValuesOf(draft: TileDraft): TopValues | null {
  if (draft.other)
    return {
      n: draft.other.n,
      dimension: draft.other.dimension,
      measure: draft.other.measure,
      other: true,
      ...(draft.other.label !== undefined ? { label: draft.other.label } : {}),
    };
  const shown = draft.chart.display?.topN;
  const [measure] = measureColumns(draft);
  const dimension = draft.dimensions.find((name) => name === draft.chart.x) ?? draft.dimensions[0];
  if (shown && !draft.by && dimension && measure && draft.chartType !== "table")
    return { n: shown, dimension, measure, other: true, shown: true };
  if (draft.limitBy || !plainTopAllowed(draft) || draft.limit === null) return null;
  const [order] = draft.orderBy;
  if (draft.orderBy.length !== 1 || !order || order.direction !== "desc") return null;
  if (!measureColumns(draft).includes(order.field)) return null;
  return { n: draft.limit, dimension: draft.dimensions[0]!, measure: order.field, other: false };
}

/** The picked dimensions "Other" may regroup: local text ones. */
export function otherDimensions(draft: TileDraft, fields: DashboardDatasetFields | undefined) {
  return draft.dimensions.filter((name) =>
    fields?.dimensions.some(
      (dimension) => dimension.name === name && dimension.type === "string" && !dimension.joined,
    ),
  );
}

/** Why the rest can't be grouped as "Other", or null when they can. */
export function otherBlocked(
  draft: TileDraft,
  fields: DashboardDatasetFields | undefined,
): string | null {
  // Core ranks a local dimension on its own query, which can't follow a relationship.
  const joined = [
    ...draft.dimensions,
    ...plainMeasures(draft),
    ...draft.orderBy.map((order) => order.field),
  ].some((name) => name.includes("."));
  if (joined) return "Other can't be combined with joined fields.";
  if (!otherDimensions(draft, fields).length) {
    // Core puts the word "Other" in the grouped field, so only a text field can hold it.
    const grouped = fields?.dimensions.find((dimension) =>
      draft.dimensions.includes(dimension.name),
    );
    return grouped
      ? `${grouped.label} isn't a text field, so the rest can't be grouped as Other.`
      : "Group by a text field to group the rest as Other.";
  }
  if (!plainMeasures(draft).length) return "Pick a measure to rank by.";
  // Core recomputes each measure over the rest; one row's value there reads one of them.
  const oneRow = oneRowMeasures(fields);
  const single = plainMeasures(draft).find((name) => oneRow.has(name));
  if (single) {
    const label = fields?.measures.find((measure) => measure.name === single)?.label ?? single;
    return `${label} is one row's value, not a total, so the rest can't be grouped as Other.`;
  }
  return null;
}

/** Why Top N values can't be added, or null when it can. */
export function topValuesBlocked(
  draft: TileDraft,
  fields: DashboardDatasetFields | undefined,
): string | null {
  if (!draft.dimensions.length) return "Pick a group first, e.g. Plan.";
  if (!measureColumns(draft).length) return "Pick a measure to rank by.";
  return plainTopAllowed(draft) ? null : otherBlocked(draft, fields);
}

/** Top 5 values, by the first measure: as a sort and limit when that's enough, else with Other. */
export function newTopValues(
  draft: TileDraft,
  fields: DashboardDatasetFields | undefined,
): TopValues | null {
  if (topValuesBlocked(draft, fields)) return null;
  if (plainTopAllowed(draft))
    return {
      n: 5,
      dimension: draft.dimensions[0]!,
      measure: measureColumns(draft)[0]!,
      other: false,
    };
  return {
    n: 5,
    dimension: otherDimensions(draft, fields)[0]!,
    measure: plainMeasures(draft)[0]!,
    other: true,
  };
}

/** The draft with these Top N values, or none. */
export function withTopValues(draft: TileDraft, top: TopValues | null): Partial<TileDraft> {
  const current = topValuesOf(draft);
  if (current?.shown) {
    const { topN: _shown, ...display } = draft.chart.display ?? {};
    void _shown;
    if (top?.shown && top.other)
      return {
        chart: { ...draft.chart, display: { ...display, topN: Math.min(top.n, MAX_SHOWN) } },
      };
    const chart = { ...draft.chart, display };
    return { chart, ...(top ? withTopValues({ ...draft, chart }, top) : {}) };
  }
  if (!top) return current?.other === false ? { orderBy: [], limit: null } : { other: null };
  if (top.other) {
    const measure = plainMeasures(draft).includes(top.measure)
      ? top.measure
      : (draft.other?.measure ?? plainMeasures(draft)[0] ?? top.measure);
    return {
      other: {
        dimension: top.dimension,
        n: Math.min(top.n, MAX_OTHER),
        measure,
        ...(top.label !== undefined ? { label: top.label } : {}),
      },
      // A row limit would cut the rows Other keeps; the sort stays.
      ...(current?.other === false ? { limit: null } : {}),
    };
  }
  return {
    other: null,
    orderBy: [{ field: top.measure, direction: "desc" }],
    limit: top.n,
  };
}

/** The draft's Top N per group, if it has it: ranked by its first sort on a field other than the groups. */
export function topPerGroupOf(draft: TileDraft): TopPerGroup | null {
  if (!draft.limitBy) return null;
  const by = draft.limitBy.by;
  const rank = draft.orderBy.find((order) => !by.includes(order.field));
  return {
    n: draft.limitBy.n,
    by,
    field: rank?.field ?? null,
    direction: rank?.direction ?? "desc",
  };
}

/** What a group's rows may be ranked by: the value columns, and groups not partitioning. */
export const rankFields = (draft: TileDraft, by: readonly string[]) => [
  ...measureColumns(draft),
  ...limitGroups(draft).filter((name) => !by.includes(name)),
];

/** Why Top N per group can't be added, or null when it can. */
export function topPerGroupBlocked(draft: TileDraft): string | null {
  if (limitGroups(draft).length < 2) return "Needs two groups, e.g. Country by month.";
  if (!measureColumns(draft).length) return "Pick a measure to rank by.";
  return null;
}

/** The top 3 of each period (or first group), by the first measure, highest first. */
export function newTopPerGroup(draft: TileDraft): TopPerGroup | null {
  if (topPerGroupBlocked(draft)) return null;
  return {
    n: 3,
    by: draft.by ? ["period"] : [draft.dimensions[0]!],
    field: measureColumns(draft)[0]!,
    direction: "desc",
  };
}

/**
 * The draft with this Top N per group, or none. Its sort reads as chat writes
 * it: the groups in order, then the ranking (`orderBy: [region ↑, revenue ↓]`),
 * and is left as it is while neither changes.
 */
export function withTopPerGroup(draft: TileDraft, top: TopPerGroup | null): Partial<TileDraft> {
  if (!top) return { limitBy: null };
  const limitBy = { n: top.n, by: [...top.by] };
  const current = topPerGroupOf(draft);
  const same =
    current &&
    current.field === top.field &&
    current.direction === top.direction &&
    current.by.join("\n") === top.by.join("\n");
  if (same) return { limitBy };
  return {
    limitBy,
    orderBy: [
      ...top.by.map((field) => ({ field, direction: "asc" as const })),
      ...(top.field ? [{ field: top.field, direction: top.direction }] : []),
    ],
  };
}

export type HavingOperator = Having["operator"];

/** How a condition reads: "Accounts is more than 100". */
export const HAVING_OPERATORS: readonly { value: HavingOperator; label: string }[] = [
  { value: "gt", label: "is more than" },
  { value: "gte", label: "is at least" },
  { value: "lt", label: "is less than" },
  { value: "lte", label: "is at most" },
  { value: "eq", label: "is" },
  { value: "neq", label: "is not" },
  { value: "between", label: "is between" },
  { value: "in", label: "is one of" },
  { value: "notIn", label: "is none of" },
];

/** The condition under another operator, its value carried over as far as it fits. */
export function withOperator(condition: Having, operator: HavingOperator): Having {
  const values = Array.isArray(condition.value) ? condition.value : [condition.value];
  const first = values[0] ?? 0;
  if (operator === "between")
    return { measure: condition.measure, operator, value: [first, values[1] ?? first] };
  if (operator === "in" || operator === "notIn")
    return { measure: condition.measure, operator, value: [...values] };
  return { measure: condition.measure, operator, value: first };
}

/** Why a condition can't be added, or null when it can. */
export function havingBlocked(draft: TileDraft): string | null {
  if (!measureColumns(draft).length) return "Pick a measure first.";
  // Core runs conditions on results before time calculations, so it refuses both together.
  if (draft.calculations.some(isTimeCalculation))
    return "Can't be combined with a running total, trailing window or previous period: remove it first.";
  if (draft.having.length >= MAX_HAVING) return `A tile takes at most ${MAX_HAVING} conditions.`;
  return null;
}

/** A new condition: the first value column is more than 0. */
export function newHaving(draft: TileDraft): Having | null {
  const [measure] = measureColumns(draft);
  return measure && !havingBlocked(draft) ? { measure, operator: "gt", value: 0 } : null;
}

/** A list of numbers as typed, "1, 2, 3", or null unless every one reads as a number. */
export function parseNumbers(text: string): number[] | null {
  const parts = text
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean);
  if (!parts.length || parts.length > 100) return null;
  const values = parts.map(Number);
  return values.every(Number.isFinite) ? values : null;
}

/** A timezone as typed: empty is UTC (null); otherwise an IANA name, or why not. */
export function parseTimezone(text: string): { value: string | null; error: string | null } {
  const name = text.trim();
  if (!name) return { value: null, error: null };
  return isTimezoneName(name)
    ? { value: name, error: null }
    : {
        value: null,
        error: 'Use an IANA timezone name, e.g. "Europe/Madrid"; leave it empty for UTC.',
      };
}

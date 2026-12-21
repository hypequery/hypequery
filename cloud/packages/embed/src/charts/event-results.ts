/**
 * Funnel and retention results (AN-V3, RFC 0027) shaped for drawing, with no
 * React. The rows are exactly what the events route returns: fixed columns
 * per operation, plus one column per breakdown dimension. Every number drawn
 * comes from them; nothing here computes a conversion the rows don't carry.
 */

type Row = Readonly<Record<string, unknown>>;

/** A step's name as it reads: `signed_up` as "Signed up". */
export function stepLabel(name: string): string {
  const words = name.replaceAll("_", " ").trim();
  return words ? words[0]!.toUpperCase() + words.slice(1) : name;
}

/** The columns a funnel always returns (RFC 0027); anything else is a breakdown value. */
export const FUNNEL_COLUMNS: ReadonlySet<string> = new Set([
  "cohort",
  "step",
  "step_index",
  "entities",
  "conversion_from_previous",
  "conversion_from_first",
  "dropoff",
]);

/** The columns retention always returns (RFC 0027). */
export const RETENTION_COLUMNS: ReadonlySet<string> = new Set([
  "cohort",
  "period",
  "entities",
  "retained",
  "rate",
]);

const number = (value: unknown): number | null => {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
};

/** The breakdown columns of a result: those its operation named, else the non-fixed ones. */
export function breakdownColumns(
  rows: readonly Row[],
  fixed: ReadonlySet<string>,
  named?: readonly string[],
): string[] {
  if (named?.length) return [...named];
  const seen: string[] = [];
  for (const row of rows)
    for (const key of Object.keys(row)) if (!fixed.has(key) && !seen.includes(key)) seen.push(key);
  return seen;
}

/** A breakdown group's label: its values joined, "(none)" for null. */
function groupLabel(row: Row, columns: readonly string[]): string {
  return columns.length
    ? columns
        .map((column) => (row[column] === null ? "(none)" : String(row[column] ?? "")))
        .join(" · ")
    : "All";
}

export type FunnelStep = {
  readonly name: string;
  readonly index: number;
  readonly entities: number;
  /** Of the previous step's entities; 1 for the first step, null when it had none. */
  readonly fromPrevious: number | null;
  /** Of the first step's entities; null when it had none. */
  readonly fromFirst: number | null;
  /** Entities lost since the previous step; 0 for the first. */
  readonly dropoff: number;
};

export type FunnelGroup = {
  readonly key: string;
  readonly label: string;
  /** The cohort's bucket start, when the funnel has a trend (`by`). */
  readonly cohort?: string;
  readonly steps: readonly FunnelStep[];
};

export type FunnelResult = {
  /** Step names in funnel order. */
  readonly steps: readonly string[];
  readonly breakdown: readonly string[];
  /** One per breakdown group (and cohort), in the order the rows rank them. */
  readonly groups: readonly FunnelGroup[];
  readonly trend: boolean;
};

/** Funnel rows as steps per group, in the rows' order. */
export function funnelResult(rows: readonly Row[], breakdown?: readonly string[]): FunnelResult {
  const columns = breakdownColumns(rows, FUNNEL_COLUMNS, breakdown);
  const trend = rows.some((row) => typeof row.cohort === "string");
  const groups = new Map<string, { label: string; cohort?: string; steps: FunnelStep[] }>();
  const names: { name: string; index: number }[] = [];
  for (const row of rows) {
    const label = groupLabel(row, columns);
    const cohort = typeof row.cohort === "string" ? row.cohort : undefined;
    const key = JSON.stringify([cohort ?? null, ...columns.map((column) => row[column] ?? null)]);
    let group = groups.get(key);
    if (!group) {
      group = { label, ...(cohort ? { cohort } : {}), steps: [] };
      groups.set(key, group);
    }
    const name = String(row.step ?? "");
    const index = number(row.step_index) ?? group.steps.length + 1;
    if (!names.some((step) => step.name === name)) names.push({ name, index });
    group.steps.push({
      name,
      index,
      entities: number(row.entities) ?? 0,
      fromPrevious: number(row.conversion_from_previous),
      fromFirst: number(row.conversion_from_first),
      dropoff: number(row.dropoff) ?? 0,
    });
  }
  for (const group of groups.values()) group.steps.sort((a, b) => a.index - b.index);
  return {
    steps: names.sort((a, b) => a.index - b.index).map((step) => step.name),
    breakdown: columns,
    groups: [...groups.entries()].map(([key, group]) => ({ key, ...group })),
    trend,
  };
}

/** The step that loses the largest share of the one before it, if any loses some. */
export function steepestDrop(steps: readonly FunnelStep[]): FunnelStep | undefined {
  let worst: FunnelStep | undefined;
  for (const step of steps.slice(1)) {
    if (step.fromPrevious === null || step.dropoff <= 0) continue;
    if (!worst || step.fromPrevious < (worst.fromPrevious ?? 1)) worst = step;
  }
  return worst;
}

export type RetentionCell = {
  readonly period: number;
  readonly retained: number;
  readonly rate: number | null;
};

export type RetentionCohort = {
  readonly cohort: string;
  readonly entities: number;
  /** By period, only those the result covers fully (RFC 0027 leaves the rest out). */
  readonly cells: ReadonlyMap<number, RetentionCell>;
};

export type RetentionGroup = {
  readonly key: string;
  readonly label: string;
  readonly cohorts: readonly RetentionCohort[];
};

export type RetentionResult = {
  readonly periods: readonly number[];
  readonly breakdown: readonly string[];
  readonly groups: readonly RetentionGroup[];
};

/** Retention rows as a cohort-by-period grid per breakdown group. */
export function retentionResult(
  rows: readonly Row[],
  breakdown?: readonly string[],
): RetentionResult {
  const columns = breakdownColumns(rows, RETENTION_COLUMNS, breakdown);
  const groups = new Map<string, { label: string; cohorts: Map<string, RetentionCohort> }>();
  const periods = new Set<number>();
  for (const row of rows) {
    const key = JSON.stringify(columns.map((column) => row[column] ?? null));
    let group = groups.get(key);
    if (!group) {
      group = { label: groupLabel(row, columns), cohorts: new Map() };
      groups.set(key, group);
    }
    const cohort = String(row.cohort ?? "");
    let entry = group.cohorts.get(cohort);
    if (!entry) {
      entry = { cohort, entities: number(row.entities) ?? 0, cells: new Map() };
      group.cohorts.set(cohort, entry);
    }
    const period = number(row.period);
    if (period === null) continue;
    periods.add(period);
    (entry.cells as Map<number, RetentionCell>).set(period, {
      period,
      retained: number(row.retained) ?? 0,
      rate: number(row.rate),
    });
  }
  return {
    periods: [...periods].sort((a, b) => a - b),
    breakdown: columns,
    groups: [...groups.entries()].map(([key, group]) => ({
      key,
      label: group.label,
      cohorts: [...group.cohorts.values()].sort((a, b) => a.cohort.localeCompare(b.cohort)),
    })),
  };
}

/**
 * Each period's retention across every cohort that covers it: retained over
 * the covering cohorts' entities, the weighted average a "retention curve"
 * reads as.
 */
export function retentionCurve(group: RetentionGroup, periods: readonly number[]) {
  return periods.map((period) => {
    let entities = 0;
    let retained = 0;
    for (const cohort of group.cohorts) {
      const cell = cohort.cells.get(period);
      if (!cell) continue;
      entities += cohort.entities;
      retained += cell.retained;
    }
    return { period, entities, retained, rate: entities ? retained / entities : null };
  });
}

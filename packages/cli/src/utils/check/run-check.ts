/**
 * `hypequery check`: compile representative queries for every dataset and
 * have the database plan them without running them. Missing columns, type
 * errors and SQL the engine can't run surface here instead of at query time.
 */

import { sampleRange } from './sample-range.js';

/** The parts of a dataset `check` reads. */
export interface CheckableDataset {
  readonly name?: string;
  readonly timeKey?: string;
  readonly filters?: Readonly<Record<string, { readonly field?: string; readonly operators?: readonly string[] }>>;
  readonly tenantKey?: string;
  /** The grains `by` may name, when the dataset restricts them. */
  readonly timeGrains?: readonly string[];
  /** Its result ceiling, which also caps how many buckets a time sample may span. */
  readonly limits?: { readonly maxResultSize?: number };
  readonly dimensions: Readonly<Record<string, unknown>>;
  readonly measures: Readonly<Record<string, unknown>>;
  readonly relationships?: Readonly<Record<string, {
    readonly kind?: string;
    readonly target?: () => { readonly tenantKey?: string; readonly dimensions?: Readonly<Record<string, unknown>> };
  }>>;
}

export interface CompiledStatement {
  readonly sql: string;
  readonly parameters: readonly unknown[];
}

/** What `compileDataset` returns, reduced to the statements a query runs. */
export interface CompiledCheckQuery extends CompiledStatement {
  readonly preflightStatements: readonly CompiledStatement[];
}

/** Compile *query*; *tenant* is the id tenant-scoped datasets are compiled for. */
export type CompileQuery = (
  dataset: CheckableDataset,
  query: Readonly<Record<string, unknown>>,
  tenant?: string,
) => CompiledCheckQuery;

/** Plan one statement without running it; returns advisory warnings, throws on an invalid plan. */
export type ExplainStatement = (statement: CompiledStatement) => Promise<readonly string[]>;

export interface CheckFinding {
  readonly label: string;
  readonly stage: 'compile' | 'plan';
  readonly message: string;
}

export interface DatasetCheckResult {
  readonly dataset: string;
  readonly queries: number;
  readonly failures: readonly CheckFinding[];
  readonly warnings: readonly string[];
}

export interface CheckDatasetsOptions {
  /**
   * Tenant ids to compile tenant-scoped queries for, tried in order: the next
   * is used only when the engine rejects a value as the wrong type for the
   * tenant column (a text id against a uuid or integer column).
   */
  readonly tenants?: readonly string[];
}

/** The grain for the time-axis query and for measures that need one: month, or one the dataset allows. */
function checkGrain(dataset: CheckableDataset): string {
  const allowed = dataset.timeGrains;
  return !allowed?.length || allowed.includes('month') ? 'month' : allowed[0]!;
}

/** The engine refused a bound value as the wrong type (Postgres or ClickHouse wording). */
function isValueTypeError(message: string): boolean {
  return /invalid input syntax for type|out of range for type|cannot parse (?:string|input)|cannot convert/i.test(message);
}

/** Grains a time measure may be checked at, in the order tried after the preferred one. */
const FALLBACK_GRAINS = ['day', 'hour', 'week', 'month', 'quarter', 'year', 'minute'];

/** The dimension a caller filter names for the time key: the key itself, or the dimension reading that column. */
function timeField(dataset: CheckableDataset): string {
  const timeKey = dataset.timeKey!;
  if (timeKey in dataset.dimensions) return timeKey;
  const match = Object.entries(dataset.dimensions)
    .find(([, dimension]) => (dimension as { column?: string } | null)?.column === timeKey);
  return match?.[0] ?? timeKey;
}

/**
 * Queries to retry with when *query* does not compile: window and shift
 * measures need a time grain they fit and exactly one bounded time range.
 */
function timeAxisVariants(dataset: CheckableDataset, query: Record<string, unknown>, grain: string): Record<string, unknown>[] {
  if (!dataset.timeKey || 'filters' in query) return [];
  const allowed = dataset.timeGrains?.length ? dataset.timeGrains : FALLBACK_GRAINS;
  // Every query here is the check's own, so its grain is free to change too.
  const preferred = typeof query.by === 'string' ? query.by : grain;
  const grains = [...new Set([preferred, ...FALLBACK_GRAINS.filter((candidate) => allowed.includes(candidate))])];
  const dimension = timeField(dataset);
  const fields = new Set([dimension]);
  for (const [alias, filter] of Object.entries(dataset.filters ?? {})) {
    if (filter.field === dimension || filter.field === dataset.timeKey) fields.add(alias);
  }
  const variants: Record<string, unknown>[] = [];
  for (const by of grains) {
    if (by !== query.by) variants.push({ ...query, by });
    const range = sampleRange(by, dataset.limits?.maxResultSize);
    if (!range) continue;
    for (const field of fields) {
      const allowed = dataset.filters?.[field]?.operators;
      if (!allowed || allowed.includes('between')) {
        variants.push({ ...query, by, filters: [{ field, operator: 'between', value: [...range] }] });
      }
      const lower = ['gte', 'gt'].find(op => !allowed || allowed.includes(op));
      const upper = ['lt', 'lte'].find(op => !allowed || allowed.includes(op));
      if (lower && upper) variants.push({ ...query, by, filters: [
        { field, operator: lower, value: range[0] },
        { field, operator: upper, value: range[1] },
      ] });
    }
  }
  return variants;
}

/**
 * True when compiling *dataset*'s queries needs a runtime tenant: it has a
 * tenant key, or joins a target that does (a tenant-less dataset may only
 * reach tenant-scoped rows within a tenant).
 */
export function needsTenant(dataset: CheckableDataset): boolean {
  if (dataset.tenantKey) return true;
  return Object.values(dataset.relationships ?? {})
    .some((relationship) => relationship.kind !== 'hasMany' && Boolean(relationship.target?.()?.tenantKey));
}

function isGroupable(dimension: unknown): boolean {
  return (dimension as { groupable?: boolean } | null)?.groupable !== false;
}

export async function checkDatasets(
  datasets: Readonly<Record<string, CheckableDataset>>,
  compile: CompileQuery,
  explain: ExplainStatement,
  options: CheckDatasetsOptions = {},
): Promise<DatasetCheckResult[]> {
  const results: DatasetCheckResult[] = [];
  for (const [key, dataset] of Object.entries(datasets)) {
    results.push(await checkDataset(key, dataset, compile, explain, options));
  }
  return results;
}

async function checkDataset(
  key: string,
  dataset: CheckableDataset,
  compile: CompileQuery,
  explain: ExplainStatement,
  options: CheckDatasetsOptions,
): Promise<DatasetCheckResult> {
  const failures: CheckFinding[] = [];
  const warnings = new Set<string>();
  const grain = checkGrain(dataset);
  const tenants = needsTenant(dataset) && options.tenants?.length ? options.tenants : [undefined];
  // Only a scoped root constrains the tenant type on every query. Otherwise
  // a measure can plan without ever touching the tenant column of a join.
  let rootTenantIndex: number | undefined;
  let queries = 0;

  /** Compile, falling back to a time grain for measures that need one, then plan. */
  const run = async (label: string, query: Record<string, unknown>): Promise<boolean> => {
    let tenantIndex = rootTenantIndex ?? 0;
    for (;;) {
      const tenant = tenants[tenantIndex];
      let compiled: CompiledCheckQuery;
      try {
        compiled = compileWithGrainFallback(dataset, query, grain, (q) => compile(dataset, q, tenant));
      } catch (error) {
        failures.push({ label, stage: 'compile', message: messageOf(error) });
        return false;
      }
      try {
        const found: string[] = [];
        for (const statement of [...compiled.preflightStatements, compiled]) found.push(...await explain(statement));
        queries += 1;
        if (dataset.tenantKey) rootTenantIndex = tenantIndex;
        for (const warning of found) warnings.add(warning);
        return true;
      } catch (error) {
        const message = messageOf(error);
        if (rootTenantIndex === undefined && tenantIndex < tenants.length - 1 && isValueTypeError(message)) {
          tenantIndex += 1;
          continue;
        }
        queries += 1;
        failures.push({ label, stage: 'plan', message });
        return false;
      }
    }
  };

  const plannable: string[] = [];
  for (const measure of Object.keys(dataset.measures)) {
    const dimensions = requiredGrouping(dataset, measure);
    const sample = { measures: [measure], ...(dimensions.length ? { dimensions } : {}) };
    if (await run(`measure ${measure}`, sample)) plannable.push(measure);
  }
  // Dimensions are grouped under a measure that plans, so a broken measure
  // isn't reported again against every dimension.
  // A plain aggregation first: a nested or total measure regroups the sample
  // (its grain, its kept dimensions) and can exceed limits a dimension alone fits.
  const ungrouped = plannable.filter(name => requiredGrouping(dataset, name).length === 0);
  const selected = ungrouped.find(name => isPlainMeasure(dataset, name)) ?? ungrouped[0] ?? plannable[0];
  const required = selected ? requiredGrouping(dataset, selected) : [];
  const withMeasure = selected ? { measures: [selected] } : {};
  // `groupable: false` dimensions are refused in `dimensions` by design.
  const own = Object.entries(dataset.dimensions).filter(([, dimension]) => isGroupable(dimension)).map(([name]) => name);
  for (const dimension of [...own, ...relatedDimensions(dataset)]) {
    await run(`dimension ${dimension}`, { dimensions: [...new Set([...required, dimension])], ...withMeasure });
  }
  if (dataset.timeKey && plannable.length > 0) {
    await run(`time grain ${grain}`, { by: grain, ...withMeasure, ...(required.length ? { dimensions: required } : {}) });
  }
  return { dataset: key, queries, failures, warnings: [...warnings] };
}

/** A single-stage aggregation: no nested grain, kept dimensions, inputs or time window. */
function isPlainMeasure(dataset: CheckableDataset, name: string): boolean {
  const measure = dataset.measures[name] as Record<string, unknown> | undefined;
  if (!measure) return false;
  return ['measure', 'uses', 'grain', 'keep', 'timeGrain', 'window', 'shift', 'interval'].every(key => measure[key] === undefined);
}

/** Totals and formulas using them need their retained dimensions in the sample. */
function requiredGrouping(dataset: CheckableDataset, name: string, seen = new Set<string>()): string[] {
  if (seen.has(name)) return [];
  seen.add(name);
  const measure = dataset.measures[name] as {
    keep?: readonly string[];
    uses?: Record<string, string>;
    measure?: string;
    grain?: readonly string[];
  } | undefined;
  const inputs = Object.values(measure?.uses ?? {});
  if (measure?.measure) inputs.push(measure.measure);
  const inherited = inputs.flatMap(input => requiredGrouping(dataset, input, seen));
  return [...new Set([...(measure?.keep ?? []), ...inherited.filter(dim => !measure?.grain?.includes(dim))])];
}

function compileWithGrainFallback(
  dataset: CheckableDataset,
  query: Record<string, unknown>,
  grain: string,
  compile: (query: Record<string, unknown>) => CompiledCheckQuery,
): CompiledCheckQuery {
  try {
    return compile(query);
  } catch (error) {
    // Time measures need a time axis they fit; try those before reporting.
    for (const variant of timeAxisVariants(dataset, query, grain)) {
      try {
        return compile(variant);
      } catch {
        // Try the next variant; the original error is the one reported.
      }
    }
    throw error;
  }
}

/** `relationship.dimension` for every to-one relationship; to-many traversal is refused by the planner. */
function relatedDimensions(dataset: CheckableDataset): string[] {
  const names: string[] = [];
  for (const [relationship, definition] of Object.entries(dataset.relationships ?? {})) {
    if (definition.kind === 'hasMany') continue;
    const target = definition.target?.();
    for (const [dimension, definition_] of Object.entries(target?.dimensions ?? {})) {
      // As listGroupableRelationshipFields: a SQL-backed target dimension is
      // queryable on its own dataset only, never through a relationship.
      if (isGroupable(definition_) && !(definition_ as { sql?: unknown } | null)?.sql) names.push(`${relationship}.${dimension}`);
    }
  }
  return names;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

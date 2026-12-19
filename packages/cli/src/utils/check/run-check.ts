/**
 * `hypequery check`: compile representative queries for every dataset and
 * have the database plan them without running them. Missing columns, type
 * errors and SQL the engine can't run surface here instead of at query time.
 */

/** The parts of a dataset `check` reads. */
export interface CheckableDataset {
  readonly name?: string;
  readonly timeKey?: string;
  readonly tenantKey?: string;
  /** The grains `by` may name, when the dataset restricts them. */
  readonly timeGrains?: readonly string[];
  readonly dimensions: Readonly<Record<string, unknown>>;
  readonly measures: Readonly<Record<string, unknown>>;
  readonly relationships?: Readonly<Record<string, {
    readonly kind?: string;
    readonly target?: () => { readonly dimensions?: Readonly<Record<string, unknown>> };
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
  const tenants = dataset.tenantKey && options.tenants?.length ? options.tenants : [undefined];
  // Settles on the first tenant id the engine accepts for this dataset.
  let tenantIndex = 0;
  let tenantSettled = tenants.length === 1;
  let queries = 0;

  /** Compile, falling back to a time grain for measures that need one, then plan. */
  const run = async (label: string, query: Record<string, unknown>): Promise<boolean> => {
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
        tenantSettled = true;
        for (const warning of found) warnings.add(warning);
        return true;
      } catch (error) {
        const message = messageOf(error);
        if (!tenantSettled && tenantIndex < tenants.length - 1 && isValueTypeError(message)) {
          tenantIndex += 1;
          continue;
        }
        queries += 1;
        tenantSettled = true;
        failures.push({ label, stage: 'plan', message });
        return false;
      }
    }
  };

  const plannable: string[] = [];
  for (const measure of Object.keys(dataset.measures)) {
    if (await run(`measure ${measure}`, { measures: [measure] })) plannable.push(measure);
  }
  // Dimensions are grouped under a measure that plans, so a broken measure
  // isn't reported again against every dimension.
  const withMeasure = plannable.length > 0 ? { measures: [plannable[0]] } : {};
  // `groupable: false` dimensions are refused in `dimensions` by design.
  const own = Object.entries(dataset.dimensions).filter(([, dimension]) => isGroupable(dimension)).map(([name]) => name);
  for (const dimension of [...own, ...relatedDimensions(dataset)]) {
    await run(`dimension ${dimension}`, { dimensions: [dimension], ...withMeasure });
  }
  if (dataset.timeKey && plannable.length > 0) {
    await run(`time grain ${grain}`, { by: grain, ...withMeasure });
  }
  return { dataset: key, queries, failures, warnings: [...warnings] };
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
    // Time measures need a time axis; try once with one before reporting.
    if (!dataset.timeKey || 'by' in query) throw error;
    try {
      return compile({ ...query, by: grain });
    } catch {
      throw error;
    }
  }
}

/** `relationship.dimension` for every to-one relationship; to-many traversal is refused by the planner. */
function relatedDimensions(dataset: CheckableDataset): string[] {
  const names: string[] = [];
  for (const [relationship, definition] of Object.entries(dataset.relationships ?? {})) {
    if (definition.kind === 'hasMany') continue;
    const target = definition.target?.();
    for (const [dimension, definition_] of Object.entries(target?.dimensions ?? {})) {
      if (isGroupable(definition_)) names.push(`${relationship}.${dimension}`);
    }
  }
  return names;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

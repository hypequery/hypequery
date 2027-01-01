import { queryReadsFinal, withFinalSafety } from './dataset-source.js';
import { buildRelationshipBuilderContext } from './relationship-builder-plan.js';
import { resolveDatasetSqlDialect } from './dataset-sql-dialect.js';
import { queryMeasureDefinitions } from './relationship-measures.js';
import type { DatasetCompilation, DatasetCompilationDescription, DatasetCompiledStatement } from '../dataset-compilation.js';
import type { DatasetQueryExecutionOptions } from '../dataset-query.js';
import { buildDatasetQueryBuilder } from './build-dataset-query-builder.js';
import type { AnyDatasetInstance, DatasetQuery } from '../types.js';
import { baseMeasureNames } from './dataset-measures.js';
import { buildDerivedDatasetSql, hasSelectedDerivedMeasure, needsOuterDatasetQuery } from './dataset-derived-query.js';
import { measureDependencyNames } from './measure-dependencies.js';
import { overfetchLimit } from './pagination.js';
import { resolveResultLimit } from './result-limits.js';
import { buildTimeMeasureDatasetSql } from './time-measure-dataset-sql.js';
import { usesTimeSeriesPlan } from './time-query-measures.js';
import { filterLeaves } from './filter-tree.js';
import { positionalBuilderStatement, renderStatement } from './statement-parameters.js';
import { datasetOnTimeKey, selectedTimeKeyError } from './dataset-time-keys.js';
import { statementRunner, type StatementRunner, type StatementTarget } from './statement-runner.js';
import { hasQueryCalculations } from './query-calculation-outputs.js';
import { prepareCalculatedDatasetQuery } from './compile-calculated-dataset-query.js';

export interface PreparedDatasetQuery extends StatementRunner {
  readonly compilation: DatasetCompilation;
}

/**
 * `execution` over-fetches one row for pagination's `hasMore`; `stream` runs
 * the effective limit as is, since a stream reports no pagination; `logical`
 * compiles the query as written, without the dataset's ceiling.
 */
export type DatasetQueryMode = 'execution' | 'stream' | 'logical';

/** The one dispatch point for dataset preview and query-builder execution. */
export function prepareDatasetQuery(
  source: AnyDatasetInstance,
  input: DatasetQuery,
  options: DatasetQueryExecutionOptions,
  mode: DatasetQueryMode = 'execution',
): PreparedDatasetQuery {
  // Every planner below compiles against the selected time axis. An unknown
  // axis is left for each planner's validation to report as a query error.
  const dataset = selectedTimeKeyError(source, input.timeKey) ? source : datasetOnTimeKey(source, input.timeKey);
  const query: DatasetQuery = structuredClone({
    ...input,
    limit: mode === 'logical' ? input.limit : resolveResultLimit(input.limit, dataset.limits).limit,
  });
  // RFC 0026: calculations plan against a view of the dataset, under an outer stage.
  if (hasQueryCalculations(query)) return prepareCalculatedDatasetQuery(dataset, query, options, mode);
  // Preserve omission while validating/planning: maxMeasures constrains an
  // explicit selection, not the dataset's default set of base measures.
  const measures = query.measures ?? baseMeasureNames(dataset.measures);
  const executionLimit = mode === 'execution' ? overfetchLimit(query.limit) : query.limit;
  const executionOptions = { ...options, executionLimit };
  const preflightStatements: DatasetCompiledStatement[] = [];
  let statement: { sql: string; parameters: unknown[] };
  let target: StatementTarget;
  let plan: DatasetCompilationDescription['plan'];
  const abortSignal = options.context?.abortSignal;
  // Raw-SQL plans lose builder settings, so they carry the FINAL pin in their SQL.
  // Called after planning, which validates the query and its enforced constraints.
  const readsFinal = () => queryReadsFinal(
    dataset,
    buildRelationshipBuilderContext(dataset, query, options.context, resolveDatasetSqlDialect(options.builderFactory)),
  );

  if (usesTimeSeriesPlan(dataset, query)) {
    plan = 'time';
    // The planner validates the selection as written, then fills the default
    // measures itself when they were omitted.
    const planned = buildTimeMeasureDatasetSql(dataset, query, executionOptions);
    const main = withFinalSafety(readsFinal(), renderStatement(planned.statement));
    const preflight = withFinalSafety(readsFinal(), renderStatement(planned.preflight));
    statement = main;
    preflightStatements.push(preflight);
    target = { kind: 'raw', statement: main };
  } else if (needsOuterDatasetQuery(dataset, query)) {
    plan = hasSelectedDerivedMeasure(dataset, query) ? 'derived' : 'aggregate';
    const derived = renderStatement(buildDerivedDatasetSql(dataset, query, executionOptions, buildDatasetQueryBuilder));
    statement = withFinalSafety(readsFinal(), derived);
    target = { kind: 'raw', statement };
  } else {
    plan = 'aggregate';
    const builder = buildDatasetQueryBuilder(dataset, query, executionOptions);
    statement = positionalBuilderStatement(builder);
    // Retain builder execution: custom builders may carry adapter settings.
    target = { kind: 'builder', builder };
  }

  const description: DatasetCompilationDescription = Object.freeze({
    kind: 'dataset-compilation', version: 1, dataset: dataset.name, plan,
    dimensions: Object.freeze([...(query.dimensions ?? [])]),
    measures: Object.freeze([...measures]),
    measureDependencies: Object.freeze(measureDependencyNames(queryMeasureDefinitions(dataset, measures), measures)),
    filters: Object.freeze(filterLeaves(query.filters).map(({ field, operator }) => Object.freeze({ field, operator }))),
    having: Object.freeze((query.having ?? []).map(({ measure, operator }) => Object.freeze({ measure, operator }))),
    segments: Object.freeze([...(query.segments ?? [])]),
    by: query.by, timeKey: query.timeKey, timezone: query.timezone,
    effectiveLimit: query.limit, executionLimit, offset: query.offset ?? 0,
    parameterCount: statement.parameters.length,
    preflightStatementCount: preflightStatements.length,
  });
  const compilation: DatasetCompilation = Object.freeze({
    sql: statement.sql,
    parameters: Object.freeze(structuredClone(statement.parameters)),
    query: Object.freeze(structuredClone({ ...query, measures })),
    preflightStatements: Object.freeze(preflightStatements.map(preflight => Object.freeze({
      sql: preflight.sql, parameters: Object.freeze(structuredClone(preflight.parameters)),
    }))),
    describe: () => description,
    toJSON: () => description,
  });
  const runner = statementRunner(options.builderFactory, target, {
    abortSignal,
    preflight: preflightStatements,
    costs: options.costs,
  });
  return { compilation, ...runner };
}

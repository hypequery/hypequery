import { queryMeasureDefinitions } from './relationship-measures.js';
import type { AnyDatasetInstance, DatasetQuery } from '../types.js';
import type { DatasetQueryExecutionOptions } from '../dataset-query.js';
import type { TimeMeasureAxis } from './time-measure-axis.js';
import { isDerivedMeasure, isMultiStageMeasure, isWindowMeasure } from './dataset-measures.js';
import { MultiStageEvaluator, type StageKey } from './multi-stage-evaluation-sql.js';
import { totalFilterScopes } from './total-filter-removal.js';
import {
  assertMultiStageDialect,
  multiStageBaseInputs,
  multiStageGrainDimensions,
  multiStageRowSource,
} from './multi-stage-dataset-sql.js';
import { buildMeasureEvaluationGraph, evaluationFormula } from './measure-evaluation-graph.js';
import { buildTimeMeasureSourceSql } from './time-measure-source-sql.js';
import { timeMeasureScanBounds } from './time-measure-scan-bounds.js';
import { buildTimeMeasureAxisSql } from './time-measure-axis-sql.js';
import { timeMeasureContextCtes, timeMeasureContextGuard } from './time-measure-context-sql.js';
import { timeMeasureLeafSql } from './time-measure-leaf-sql.js';
import { derivedProjection } from './derived-measure-sql.js';
import { buildTimeMeasureResultSql } from './time-measure-result-sql.js';
import type { StatementParameters } from './statement-parameters.js';
import type { PlannedTimeMeasureStatements } from './time-measure-dataset-sql.js';

/** Aggregate each dependency in its evaluation context, then evaluate formulas. */
export function buildCompositeTimeMeasureSql(
  ds: AnyDatasetInstance,
  query: DatasetQuery,
  options: DatasetQueryExecutionOptions,
  axis: TimeMeasureAxis,
  parameters: StatementParameters,
): PlannedTimeMeasureStatements {
  const { dialect } = parameters;
  const measures = queryMeasureDefinitions(ds, query.measures ?? []);
  const graph = buildMeasureEvaluationGraph(measures, query.measures ?? []);
  const leaves = graph.nodes.filter(node => !isDerivedMeasure(node.definition));
  // A leaf reads a base measure, or (RFC 0034) a nested or total measure whose
  // stages aggregate base measures over the same rows.
  const leafInput = (node: (typeof leaves)[number]) => (isWindowMeasure(node.definition) ? node.definition.measure : node.name);
  const multiStage = leaves.map(leafInput).filter(name => isMultiStageMeasure(measures[name]));
  assertMultiStageDialect(dialect, multiStage);
  const baseNames = new Set(leaves.flatMap(node => {
    const input = leafInput(node);
    return isMultiStageMeasure(measures[input]) ? multiStageBaseInputs(ds, [input]) : [input];
  }));
  const grainDimensions = multiStageGrainDimensions(ds, multiStage);
  const scanBounds = timeMeasureScanBounds(ds, query, axis);
  const source = buildTimeMeasureSourceSql(ds, query, baseNames, axis.filters, options, parameters, { grainDimensions, scanBounds });
  // RFC 0034 `removeFilters`: one more scoped source per caller-filter scope a
  // total reads under, with the same columns and fewer (non-time) caller filters.
  const scopes = totalFilterScopes(ds, multiStage, axis.filters);
  const sourceOf = new Map<string, string>([[scopes.root, '_hq_source']]);
  const unfilteredCtes: string[] = [];
  for (const [scope, filters] of scopes.scopes) {
    if (scope === scopes.root) continue;
    const suffix = `_t${sourceOf.size}`;
    const alternate = buildTimeMeasureSourceSql(
      ds, { ...query, filters: [...filters] }, baseNames, filters, options, parameters, { grainDimensions, suffix, scanBounds },
    );
    unfilteredCtes.push(...alternate.ctes);
    sourceOf.set(scope, `_hq_source${suffix}`);
  }
  const timeAxis = buildTimeMeasureAxisSql(parameters, source, axis);
  const contexts = timeMeasureContextCtes(dialect, graph.contexts, axis);
  const stageKeys: StageKey[] = [
    { id: 'period', alias: '_hq_period', expression: '_hq_period' },
    ...source.dimensions.map(dimension => ({
      id: `d:${dimension.name}`, alias: dimension.alias, expression: dimension.alias,
      // Relationship dimensions too: only time keys are always kept by a total.
      dimension: dimension.name,
    })),
  ];
  const inputs = leaves.map(node => {
    const window = isWindowMeasure(node.definition) ? node.definition : undefined;
    const input = leafInput(node);
    const base = isMultiStageMeasure(measures[input])
      // Stages run over the rows each output period reads: its bucket, its
      // shifted bucket, or its window.
      ? (rows: string, rowsOver: (source: string) => string) => {
        // A filled time grain counts buckets in the range this leaf's rows were read from.
        const fillRange = {
          join: `LEFT JOIN _hq_ranges${node.id} AS fb ON fb._hq_period = s._hq_period`,
          lower: 'fb._hq_scan_lower', upper: 'fb._hq_scan_upper', upperInclusive: 'fb._hq_scan_upper_inclusive',
        };
        // Each scope's rows, mapped to periods like this leaf's own rows.
        const scopeOf = new Map<string, string>([[rows, scopes.root]]);
        const mapped = new Map<string, string>([[scopes.root, rows]]);
        const rowsForTotal = (name: string, reader: string) => {
          const scope = scopes.next(scopeOf.get(reader) ?? scopes.root, name);
          const known = mapped.get(scope);
          if (known !== undefined) return { rows: known };
          const alternate = sourceOf.get(scope)!;
          const cte = `${rows}${alternate.replace('_hq_source', '')}`;
          mapped.set(scope, cte);
          scopeOf.set(cte, scope);
          return { rows: cte, cte: `${cte} AS (${rowsOver(alternate)})` };
        };
        const evaluator = new MultiStageEvaluator(
          dialect, measures, multiStageRowSource(dialect, rows, source, { fillRange, rowsForTotal }), `_hq_ms${node.id}`,
        );
        const cte = evaluator.evaluate(input, stageKeys);
        return { ctes: evaluator.ctes, cte };
      }
      : source.bases.find(base => base.name === input)!;
    return { node, ...timeMeasureLeafSql(dialect, node.id, node.context, base, window, axis, source.dimensions, source.timezone) };
  });
  const keys = source.dimensions.map(dim => dim.alias);
  const combinations = keys.length ? ` CROSS JOIN (SELECT DISTINCT ${keys.join(', ')} FROM ${dialect.derivedTable(inputs.map(input => `SELECT ${keys.join(', ')} FROM ${input.population}`).join(' UNION ALL '), '_hq_populations')}) AS _hq_combinations` : '';
  const guardCtes = [...source.ctes, ...unfilteredCtes, ...timeAxis.ctes, ...contexts, ...inputs.flatMap(input => input.ctes)];
  const ctes = [...guardCtes,
    `_hq_skeleton AS (SELECT * FROM _hq_series${combinations})`];
  let previous = '_hq_skeleton';
  // The columns of `previous`, for engines that cannot select all-but-some.
  const columns = ['_hq_period', ...keys];
  for (const input of inputs) {
    const { node } = input;
    const output = `_hq_value${node.id}`;
    const next = `_hq_evaluated${node.id}`;
    const value = input.count ? `coalesce(m.${output}, 0)` : `m.${output}`;
    if (input.cumulative) {
      const partition = dialect.packRow(keys.length ? keys.map(key => `s.${key}`) : ['0']);
      const lookup = `_hq_lookup${node.id}`;
      ctes.push(`${lookup} AS (SELECT s.*, c._hq_eval_end, ${partition} AS _hq_partition FROM ${previous} AS s INNER JOIN _hq_context${input.context} AS c ON s._hq_period = c._hq_period)`);
      const kept = columns.map(column => `s.${column}`);
      const asof = dialect.asofLeftJoin(input.aggregate, 'm', [['s._hq_partition', 'm._hq_partition']], ['s._hq_eval_end', 'm._hq_time']);
      ctes.push(`${next} AS (SELECT ${dialect.selectAllExcept('s', ['_hq_eval_end', '_hq_partition'], kept)}, ${value} AS ${output} FROM ${lookup} AS s ${asof})`);
    } else {
      const condition = ['s._hq_period = m._hq_period', ...keys.map(key => dialect.isNotDistinctFrom(`s.${key}`, `m.${key}`))];
      ctes.push(`${next} AS (SELECT s.*, ${value} AS ${output} FROM ${previous} AS s LEFT JOIN ${input.aggregate} AS m ON ${condition.join(' AND ')})`);
    }
    columns.push(output);
    previous = next;
  }
  for (const node of graph.nodes.filter(node => isDerivedMeasure(node.definition))) {
    const next = `_hq_formula${node.id}`;
    ctes.push(`${next} AS (SELECT *, ${derivedProjection(dialect, `_hq_value${node.id}`, evaluationFormula(node))} FROM ${previous})`);
    columns.push(`_hq_value${node.id}`);
    previous = next;
  }
  const period = options.periodAsBucket === true ? 'v._hq_period' : dialect.periodValue('v._hq_period', axis.grain);
  const projections = [`${period} AS period`, ...source.dimensions.map(dim => `v.${dim.alias} AS ${dialect.quoteIdentifier(dim.name)}`),
    ...Object.entries(graph.outputs).map(([name, id]) => `v._hq_value${id} AS ${dialect.quoteIdentifier(name)}`)];
  ctes.push(`_hq_values AS (SELECT ${projections.join(', ')} FROM ${previous} AS v)`);
  const guard = [timeAxis.guard, timeAxis.rangeGuard, ...graph.contexts.map(context => timeMeasureContextGuard(dialect, context, axis)), ...inputs.map(input => input.guard)].join(' + ');
  return {
    statement: { text: buildTimeMeasureResultSql(ds, query, options, source.dimensions, ctes, guard, true), parameters },
    preflight: { text: `WITH ${guardCtes.join(',\n')} SELECT ${guard} AS _hq_validated FROM _hq_bounds`, parameters },
  };
}

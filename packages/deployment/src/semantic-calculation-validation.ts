/**
 * Contract-driven checks for RFC 0026 query-scoped calculations.
 *
 * The protocol validator has already proven the envelope: shapes, output
 * names, references between entries, and that partitions name selected
 * dimensions. What remains needs the contract and the caller's visibility:
 * every published input is a measure the caller may see and of a kind the
 * calculation accepts, filter conditions use filters the caller may apply,
 * a nested calculation's grain names dimensions the caller may group by
 * (RFC 0032), and the counts stay within the dataset's ceilings.
 */

import type {
  ProtocolDatasetQuery,
  ProtocolDeploymentDatasetAnyVersion,
  ProtocolQueryCalculation,
} from '@hypequery/protocol';
import { comparisonField } from './utils/semantic-comparison-field.js';

interface CalculationViolation {
  readonly message: string;
  readonly path: string;
}

/** What the caller may use, already narrowed to its visibility. */
export interface CalculationSurface {
  readonly measures: ReadonlySet<string>;
  readonly filters: ReadonlyMap<string, ReadonlySet<string>>;
  /** Dimensions the caller may group by: what a nested calculation's grain may name. */
  readonly groupable: ReadonlySet<string>;
  readonly hasTimeField: boolean;
  /** Most dimensions one grouping may have; a nested inner stage groups by dimensions ∪ grain. */
  readonly maxDimensions: number;
}

type MeasureShape = {
  readonly name: string;
  readonly kind?: string;
  readonly aggregation?: string;
  readonly uses?: readonly { readonly measure: unknown }[];
  /** A window, shift, nested or total measure's input. */
  readonly measure?: unknown;
};

/** RFC 0034 measures, computed in grouped stages. */
const isMultiStage = (measure: MeasureShape | undefined) => measure?.kind === 'nested' || measure?.kind === 'total';

const UNFILTERABLE = new Set(['argMax', 'argMin', 'merge']);
const CUMULATIVE = new Set(['sum', 'count', 'min', 'max']);
const COMPARE_SUFFIXES = ['_previous', '_change', '_change_pct'];

/** Every output column a query's calculations add, in output order. */
export function calculationOutputNames(operation: ProtocolDatasetQuery): string[] {
  return (operation.calculations ?? []).flatMap(entry => (
    'compare' in entry
      ? entry.compare.measures.flatMap(measure => COMPARE_SUFFIXES.map(suffix => `${String(measure)}${suffix}`))
      : [String(entry.name)]
  ));
}

/** How many filter-calculation conditions the query adds to the predicate budget. */
export function calculationConditionCount(operation: ProtocolDatasetQuery): number {
  return (operation.calculations ?? []).reduce((count, entry) => count + ('filter' in entry ? entry.filter.where.length : 0), 0);
}

export function validateSemanticCalculations(
  operation: ProtocolDatasetQuery,
  dataset: ProtocolDeploymentDatasetAnyVersion,
  surface: CalculationSurface,
): readonly CalculationViolation[] {
  const violations: CalculationViolation[] = [];
  const fail = (message: string, path: string) => violations.push({ message, path });
  const measures = new Map(
    (dataset.measures as readonly MeasureShape[]).map(measure => [String(measure.name), measure]),
  );
  const dimensions = new Map(dataset.dimensions.map(dimension => [String(dimension.name), dimension]));
  const outputs = new Set<string>();

  /** A published input, or undefined when it reads an earlier output or failed. */
  const published = (name: string, path: string): MeasureShape | undefined => {
    if (outputs.has(name)) return undefined;
    const measure = measures.get(name);
    // A hidden measure reads exactly like an unknown one (RFC 0019).
    if (measure === undefined || !surface.measures.has(name)) {
      fail(`Unknown measure "${name}".`, path);
      return undefined;
    }
    return measure;
  };
  const timed = (measure: MeasureShape | undefined) => measure?.kind === 'shift' || measure?.kind === 'window';
  /** A time measure, or a derived one computed from any. */
  const dependsOnTime = (measure: MeasureShape | undefined, seen: ReadonlySet<string> = new Set()): boolean => {
    if (measure === undefined || seen.has(measure.name)) return false;
    if (timed(measure)) return true;
    const next = new Set([...seen, measure.name]);
    return (measure.uses ?? []).some(use => dependsOnTime(measures.get(String(use.measure)), next));
  };

  (operation.calculations ?? []).forEach((entry: ProtocolQueryCalculation, index) => {
    const path = `$.operation.calculations[${index}]`;
    if ('filter' in entry) {
      const measure = published(String(entry.filter.measure), `${path}.filter.measure`);
      if (measure !== undefined && measure.kind !== undefined) {
        fail(`A filter calculation must filter a base measure; "${measure.name}" is not one.`, `${path}.filter.measure`);
      } else if (measure !== undefined && UNFILTERABLE.has(String(measure.aggregation))) {
        fail(`"${measure.name}" is a ${measure.aggregation} measure, which does not accept filters.`, `${path}.filter.measure`);
      }
      entry.filter.where.forEach((expression, at) => {
        const wherePath = `${path}.filter.where[${at}]`;
        const comparison = comparisonField(expression);
        const operators = comparison === null ? undefined : surface.filters.get(comparison.field);
        if (comparison === null || operators === undefined) {
          fail(`Unknown or unfilterable field "${comparison?.field ?? ''}".`, wherePath);
          return;
        }
        if (!operators.has(comparison.operator)) {
          fail(`Operator "${comparison.operator}" is not allowed on "${comparison.field}".`, `${wherePath}.operator`);
        }
        if (dimensions.get(comparison.field)?.type === 'timestamp' || String(dataset.timeField) === comparison.field) {
          fail(`A filter calculation cannot compare time field "${comparison.field}"; bound time with filters.`, wherePath);
        }
      });
    } else if ('shift' in entry) {
      const measure = published(String(entry.shift.measure), `${path}.shift.measure`);
      if (timed(measure)) fail(`"${measure!.name}" is already a ${measure!.kind} measure.`, `${path}.shift.measure`);
    } else if ('window' in entry) {
      const measure = published(String(entry.window.measure), `${path}.window.measure`);
      if (isMultiStage(measure) && 'cumulative' in entry.window) {
        // RFC 0034: stages are re-evaluated over each window's rows, which a running window never bounds.
        fail(`A cumulative window cannot read nested or total measure "${measure!.name}".`, `${path}.window.cumulative`);
      } else if (measure !== undefined && measure.kind !== undefined && !isMultiStage(measure)) {
        fail(`A window calculation must window a base measure; "${measure.name}" is not one.`, `${path}.window.measure`);
      } else if (!isMultiStage(measure) && measure !== undefined && 'cumulative' in entry.window
        && !CUMULATIVE.has(String(measure.aggregation))) {
        fail(`Cannot accumulate ${measure.aggregation}; use sum, count, min, or max.`, `${path}.window.cumulative`);
      }
    } else if ('compare' in entry) {
      entry.compare.measures.forEach((name, at) => {
        const measure = outputs.has(String(name)) ? undefined : measures.get(String(name));
        if (timed(measure)) fail(`"${String(name)}" is already a ${measure!.kind} measure.`, `${path}.compare.measures[${at}]`);
      });
    } else if ('nested' in entry) {
      // RFC 0032: the inner stage groups by dimensions the query may not select.
      const measure = published(String(entry.nested.measure), `${path}.nested.measure`);
      if (dependsOnTime(measure)) {
        fail(`A nested calculation cannot read "${measure!.name}", which depends on a window or shift measure.`, `${path}.nested.measure`);
      }
      entry.nested.grain.forEach((name, at) => {
        if (!surface.groupable.has(String(name))) {
          fail(`Unknown or non-groupable dimension "${String(name)}".`, `${path}.nested.grain[${at}]`);
        }
      });
      const grouping = new Set([...(operation.dimensions ?? []), ...entry.nested.grain].map(String));
      if (grouping.size > surface.maxDimensions) {
        fail(`A nested calculation groups by at most ${surface.maxDimensions} dimensions, its grain included.`, `${path}.nested.grain`);
      }
    }
    if (('shift' in entry || 'window' in entry || 'compare' in entry) && !surface.hasTimeField) {
      fail('This dataset has no time field, so time calculations do not apply.', path);
    }
    for (const output of 'compare' in entry
      ? entry.compare.measures.flatMap(measure => COMPARE_SUFFIXES.map(suffix => `${String(measure)}${suffix}`))
      : [String(entry.name)]) {
      outputs.add(output);
    }
  });

  if (operation.other !== undefined) {
    const { dimension, measure } = operation.other;
    if (dimensions.get(String(dimension))?.type !== 'string') {
      fail(`"other" groups a string dimension; "${String(dimension)}" is not one.`, '$.operation.other.dimension');
    }
    const ranked = published(String(measure), '$.operation.other.measure');
    if (timed(ranked) || isMultiStage(ranked)) fail(`"other" cannot rank by ${ranked!.kind} measure "${ranked!.name}".`, '$.operation.other.measure');
  }
  return violations;
}

import type { DatasetMeasureDefinition, DimensionDefinition, MultiStageMeasureDefinition } from '../types.js';
import { isSupportedTimeGrain } from '../constants.js';
import { isSafeSQLIdentifier } from '../sql-utils.js';
import {
  getBaseMeasure,
  isBaseMeasure,
  isDerivedMeasure,
  isMultiStageMeasure,
  isNestedMeasure,
  isShiftMeasure,
  isWindowMeasure,
} from './dataset-measures.js';
import { measureDependencies } from './measure-dependencies.js';

/** Dimensions a nested or total measure may name in `grain`, `keep` or `exclude`. */
export const MAX_MULTI_STAGE_DIMENSIONS = 8;
/** Nested and total measures on any one dependency path. */
export const MAX_MULTI_STAGE_DEPTH = 3;
const REDUCTIONS: ReadonlySet<string> = new Set(['sum', 'avg', 'min', 'max']);
const FILLABLE: ReadonlySet<string> = new Set(['sum', 'count']);

interface MultiStageDatasetShape {
  readonly dimensions?: Readonly<Record<string, DimensionDefinition>>;
  readonly timeKey?: string;
  readonly timeKeys?: readonly string[];
}

type Measures = Readonly<Record<string, DatasetMeasureDefinition>>;

/** Multi-stage measures on the longest dependency path below `name`, itself included. */
export function multiStageDepth(measures: Measures, name: string, seen: ReadonlySet<string> = new Set()): number {
  if (seen.has(name) || !Object.hasOwn(measures, name)) return 0;
  const definition = measures[name];
  const next = new Set([...seen, name]);
  const inner = Math.max(0, ...measureDependencies(definition).map(input => multiStageDepth(measures, input, next)));
  return inner + (isMultiStageMeasure(definition) ? 1 : 0);
}

/** True when `name` reads a window or shift measure at any depth. */
export function dependsOnTimeMeasure(measures: Measures, name: string, seen: Set<string> = new Set()): boolean {
  if (seen.has(name) || !Object.hasOwn(measures, name)) return false;
  seen.add(name);
  const definition = measures[name];
  if (isWindowMeasure(definition) || isShiftMeasure(definition)) return true;
  return measureDependencies(definition).some(input => dependsOnTimeMeasure(measures, input, seen));
}

/** The local dimension names a multi-stage measure groups by. */
export function multiStageDimensionNames(definition: MultiStageMeasureDefinition): readonly string[] {
  if (isNestedMeasure(definition)) return definition.grain;
  return definition.keep ?? definition.exclude ?? [];
}

function dimensionProblem(
  dataset: MultiStageDatasetShape,
  names: unknown,
  label: string,
  allowEmpty: boolean,
): string | undefined {
  if (!Array.isArray(names)) return `${label} must be an array of dimension names.`;
  if (!allowEmpty && names.length === 0) return `${label} must name at least one dimension.`;
  if (names.length > MAX_MULTI_STAGE_DIMENSIONS) return `${label} may name at most ${MAX_MULTI_STAGE_DIMENSIONS} dimensions.`;
  if (new Set(names).size !== names.length) return `${label} must not repeat a dimension.`;
  const dimensions = dataset.dimensions ?? {};
  const timeAxes = new Set([dataset.timeKey, ...(dataset.timeKeys ?? [])].filter(Boolean));
  for (const name of names) {
    if (typeof name !== 'string' || name.includes('.')) {
      return `${label} names "${String(name)}"; only this dataset's own dimensions can be named.`;
    }
    if (!Object.hasOwn(dimensions, name)) return `${label} names unknown dimension "${name}".`;
    const dimension = dimensions[name];
    if (dimension.groupable === false) return `${label} names dimension "${name}", which is not groupable.`;
    // A time axis is grouped by `timeGrain` buckets, never by its raw instant.
    if (timeAxes.has(name) || (dimension.column !== undefined && timeAxes.has(dimension.column))) {
      return `${label} names time key "${name}"; use timeGrain to group by a time bucket.`;
    }
  }
  return undefined;
}

function problem(
  dataset: MultiStageDatasetShape,
  measures: Measures,
  name: string,
  definition: MultiStageMeasureDefinition,
): string | undefined {
  if (!isSafeSQLIdentifier(name)) return 'name is not a safe identifier.';
  const input = definition.measure;
  if (typeof input !== 'string' || input.includes('.')) {
    return `reads "${String(input)}"; only this dataset's own measures can be read.`;
  }
  if (!Object.hasOwn(measures, input)) return `reads missing measure "${input}".`;
  const read = measures[input];
  if (!(isBaseMeasure(read) || isDerivedMeasure(read) || isMultiStageMeasure(read))) {
    return `reads "${input}"; it must read a base, derived, nested or total measure.`;
  }
  if (dependsOnTimeMeasure(measures, input)) {
    return `reads "${input}", which depends on a window or shift measure; those have no value per grain group.`;
  }
  if (isNestedMeasure(definition)) {
    if (!REDUCTIONS.has(definition.then as string)) return 'then must be one of sum, avg, min or max.';
    const grainProblem = dimensionProblem(dataset, definition.grain, 'grain', definition.timeGrain !== undefined);
    if (grainProblem) return grainProblem;
    if (definition.timeGrain !== undefined) {
      if (!dataset.timeKey) return 'timeGrain requires the dataset to declare a timeKey.';
      if (!isSupportedTimeGrain(definition.timeGrain)) return 'timeGrain must be a supported time grain.';
    }
    if (definition.fillTimeGrain !== undefined) {
      if (definition.fillTimeGrain !== true) return 'fillTimeGrain must be true when set.';
      if (definition.timeGrain === undefined) return 'fillTimeGrain requires timeGrain.';
      const base = getBaseMeasure(measures as Record<string, DatasetMeasureDefinition>, input);
      // An empty calendar bucket is 0 only for an additive measure.
      if (!base || !FILLABLE.has(base.aggregation)) {
        return 'fillTimeGrain requires a sum or count base measure, whose empty buckets are 0.';
      }
    }
  } else {
    const { keep, exclude, removeFilters } = definition as { keep?: unknown; exclude?: unknown; removeFilters?: unknown };
    if ((keep === undefined) === (exclude === undefined)) return 'must declare exactly one of keep or exclude.';
    if (removeFilters !== undefined && removeFilters !== true) return 'removeFilters must be true when set.';
    const dimensionsProblem = keep !== undefined
      ? dimensionProblem(dataset, keep, 'keep', true)
      : dimensionProblem(dataset, exclude, 'exclude', false);
    if (dimensionsProblem) return dimensionsProblem;
  }
  if (multiStageDepth(measures, name) > MAX_MULTI_STAGE_DEPTH) {
    return `chains more than ${MAX_MULTI_STAGE_DEPTH} nested or total measures.`;
  }
  return undefined;
}

/**
 * RFC 0034 authoring checks. Runs after the dependency graph is known to be
 * acyclic, so depth is finite.
 */
export function validateMultiStageMeasures(
  datasetName: string,
  dataset: MultiStageDatasetShape,
  measures: Measures,
): void {
  for (const [name, definition] of Object.entries(measures)) {
    if (!isMultiStageMeasure(definition)) continue;
    const reason = problem(dataset, measures, name, definition);
    if (reason) {
      const kind = isNestedMeasure(definition) ? 'nested' : 'total';
      throw new Error(`Invalid dataset "${datasetName}": ${kind} measure "${name}" ${reason}`);
    }
  }
}

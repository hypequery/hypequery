import { measureDependencyNames } from './measure-dependencies.js';
import type { AnyDatasetInstance, DatasetQuery, ShiftMeasureDefinition, WindowMeasureDefinition, DerivedMeasureDefinition, DatasetMeasureDefinition } from '../types.js';
import { isMultiStageMeasure, isShiftMeasure, isWindowMeasure } from './dataset-measures.js';

export type TimeMeasureDefinition = WindowMeasureDefinition | ShiftMeasureDefinition;

export function selectedTimeMeasures(dataset: AnyDatasetInstance, query: DatasetQuery): Map<string, TimeMeasureDefinition> {
  const names = measureDependencyNames(dataset.measures, query.measures ?? []);
  const measures = new Map<string, TimeMeasureDefinition>();
  for (const name of names) {
    const definition = Object.hasOwn(dataset.measures, name) ? dataset.measures[name] : undefined;
    if (isWindowMeasure(definition) || isShiftMeasure(definition)) measures.set(name, definition);
  }
  return measures;
}

/**
 * True when the query needs the bounded time-axis planner: it selects a window
 * or shift measure, or asks for a filled series (RFC 0029).
 */
export function usesTimeSeriesPlan(dataset: AnyDatasetInstance, query: DatasetQuery): boolean {
  return query.fill === true || selectedTimeMeasures(dataset, query).size > 0;
}

export function usesTimeMeasure(definition: DerivedMeasureDefinition, measures: Readonly<Record<string, DatasetMeasureDefinition>>): boolean {
  return measureDependencyNames(measures, Object.values(definition.uses)).some(name => isWindowMeasure(measures[name]) || isShiftMeasure(measures[name]));
}

export function rejectTimeMeasuresOnBackend(dataset: AnyDatasetInstance, query: DatasetQuery): void {
  // RFC 0034: nested and total measures are planned in grouped stages, never on a backend.
  const multiStage = measureDependencyNames(dataset.measures, (query.measures ?? []).filter(name => !name.includes('.')))
    .filter(name => isMultiStageMeasure(dataset.measures[name]));
  if (multiStage.length > 0) {
    throw new Error(`Nested and total dataset measures (${multiStage.map(name => `"${name}"`).join(', ')}) require the queryBuilder execution path.`);
  }
  const measures = [...selectedTimeMeasures(dataset, query).values()];
  if (!measures.length) return;
  const windows = measures.some(isWindowMeasure);
  const shifts = measures.some(isShiftMeasure);
  const subject = windows && shifts ? 'Window and shift' : shifts ? 'Shift' : 'Window';
  throw new Error(`${subject} dataset measures require the queryBuilder execution path.`);
}

/**
 * Query-time rules for nested and total measures (RFC 0034) that depend on
 * the query: how wide the widest stage groups, whether a time grain fits in
 * the buckets around it, and the time range a filled time grain needs.
 */

import type { AnyDatasetInstance, DatasetMeasureDefinition, DatasetQuery, TimeGrain } from '../types.js';
import { getDerivedMeasure, isNestedMeasure, isShiftMeasure, isTotalMeasure, isWindowMeasure } from './dataset-measures.js';
import { selectedMultiStageMeasures } from './multi-stage-dataset-sql.js';
import { resolveTimeAxisRange } from './time-axis-bounds.js';

/** Time grains from finest to coarsest. */
const GRAIN_ORDER: readonly TimeGrain[] = ['minute', 'hour', 'day', 'week', 'month', 'quarter', 'year'];

/** Grains a week bucket does not fit inside: a week can span two of them. */
const WEEK_STRADDLES: ReadonlySet<TimeGrain> = new Set(['month', 'quarter', 'year']);

interface Grouping {
  readonly dimensions: ReadonlySet<string>;
  readonly grains: ReadonlySet<TimeGrain>;
}

/** Walk every stage `name` is evaluated at, starting from the query's grouping. */
function walk(
  measures: Readonly<Record<string, DatasetMeasureDefinition>>,
  name: string,
  grouping: Grouping,
  visit: (name: string, grouping: Grouping) => void,
  depth = 0,
): void {
  // Depth is bounded by authoring validation; this only stops a malformed model.
  if (depth > 16 || !Object.hasOwn(measures, name)) return;
  visit(name, grouping);
  const definition = measures[name];
  if (isNestedMeasure(definition)) {
    walk(measures, definition.measure, {
      dimensions: new Set([...grouping.dimensions, ...definition.grain]),
      grains: new Set([...grouping.grains, ...(definition.timeGrain === undefined ? [] : [definition.timeGrain])]),
    }, visit, depth + 1);
  } else if (isTotalMeasure(definition)) {
    const kept = [...grouping.dimensions].filter(dimension => (
      definition.keep !== undefined ? definition.keep.includes(dimension) : !(definition.exclude ?? []).includes(dimension)
    ));
    walk(measures, definition.measure, { dimensions: new Set(kept), grains: grouping.grains }, visit, depth + 1);
  } else if (isWindowMeasure(definition) || isShiftMeasure(definition)) {
    // A query's window or shift calculation evaluates its input at the same grouping.
    walk(measures, definition.measure, grouping, visit, depth + 1);
  } else {
    const derived = getDerivedMeasure(measures as Record<string, DatasetMeasureDefinition>, name);
    for (const input of Object.values(derived?.uses ?? {})) walk(measures, input, grouping, visit, depth + 1);
  }
}

export function multiStageQueryErrors(ds: AnyDatasetInstance, query: DatasetQuery): string[] {
  const selected = (query.measures ?? []).filter(name => !name.includes('.'));
  if (selectedMultiStageMeasures(ds, selected).length === 0) return [];
  const measures = ds.measures;
  const errors = new Set<string>();
  const maxDimensions = ds.limits?.maxDimensions;
  const root: Grouping = {
    dimensions: new Set(query.dimensions ?? []),
    grains: new Set(query.by === undefined ? [] : [query.by]),
  };
  for (const name of selected) {
    walk(measures, name, root, (stage, grouping) => {
      const definition = measures[stage];
      if (maxDimensions !== undefined && grouping.dimensions.size > maxDimensions) {
        errors.add(`Measure "${name}" groups a stage by ${grouping.dimensions.size} dimensions (max ${maxDimensions}).`);
      }
      // A total keeps dimensions the query groups by. Without them its name would
      // silently mean a coarser number (a product's units read as the grand total).
      if (isTotalMeasure(definition) && definition.keep !== undefined) {
        const missing = definition.keep.filter(dimension => !grouping.dimensions.has(dimension));
        if (missing.length > 0) {
          errors.add(`Measure "${stage}" is a total per ${definition.keep.join(', ')}, so the query must group by `
            + `${missing.join(', ')}. Without it the value would be a different number; use a measure with keep: [] for the grand total.`);
        }
      }
      if (!isNestedMeasure(definition) || definition.timeGrain === undefined) return;
      const grain = definition.timeGrain;
      // A time grain coarser than the buckets around it would make "average daily" read hourly values.
      const finer = [...grouping.grains].find(outer => GRAIN_ORDER.indexOf(outer) < GRAIN_ORDER.indexOf(grain));
      if (finer !== undefined) {
        errors.add(`Measure "${stage}" groups by ${grain} inside ${finer} buckets, so each ${finer} would hold part of a ${grain}; query by ${grain} or coarser.`);
      }
      const straddled = [...grouping.grains].find(outer => grain === 'week' && WEEK_STRADDLES.has(outer));
      if (straddled !== undefined) {
        errors.add(`Measure "${stage}" groups by week inside ${straddled} buckets; a week can span two ${straddled}s, so use day or a ${straddled} grain.`);
      }
      if (definition.fillTimeGrain === true && !resolveTimeAxisRange(ds, query.filters ?? [])) {
        errors.add(`Measure "${stage}" counts empty ${grain} buckets, so the query needs exactly one bounded time range: between, or gt/gte with lt/lte.`);
      }
    });
  }
  return [...errors];
}

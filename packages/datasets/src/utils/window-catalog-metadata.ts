import type {
  MeasureTimeInterval,
  NestedMeasureDefinition,
  NestedMeasureReduction,
  ShiftMeasureDefinition,
  TimeGrain,
  TotalMeasureDefinition,
  WindowMeasureDefinition,
} from '../types.js';

/**
 * Additive metadata shared by local catalogs and their agent-safe projection:
 * a window or shift measure's kind and parameters (RFC 0015), and a nested or
 * total measure's kind and grouping (RFC 0034).
 */
export interface WindowCatalogMetadata {
  kind?: 'window' | 'shift' | 'nested' | 'total';
  interval?: MeasureTimeInterval;
  measure?: string;
  trailing?: MeasureTimeInterval;
  toDate?: Exclude<TimeGrain, 'minute'>;
  cumulative?: true;
  requiresTimeRange?: true;
  supportedGrains?: TimeGrain[];
  /** Nested: the dimensions the first stage adds to the query's grouping. */
  grain?: string[];
  /** Nested: the time bucket the first stage adds. */
  timeGrain?: TimeGrain;
  /** Nested: empty calendar buckets count as 0. */
  fillTimeGrain?: true;
  /** Nested: how per-group values are reduced. */
  then?: NestedMeasureReduction;
  /** Total: the query dimensions it keeps. */
  keep?: string[];
  /** Total: the query dimensions it drops. */
  exclude?: string[];
  /** Total: the caller's filters on the dimensions it drops don't narrow it. */
  removeFilters?: true;
}

type MeasureKindSource =
  | WindowMeasureDefinition
  | ShiftMeasureDefinition
  | NestedMeasureDefinition
  | TotalMeasureDefinition
  | WindowCatalogMetadata;

function multiStageCatalogMetadata(definition: MeasureKindSource): WindowCatalogMetadata | undefined {
  const typed = '__type' in definition ? definition.__type : undefined;
  const kind = '__type' in definition ? undefined : definition.kind;
  const nested = typed === 'nested_measure_definition' || kind === 'nested';
  const total = typed === 'total_measure_definition' || kind === 'total';
  if (!nested && !total) return undefined;
  const value = definition as Partial<NestedMeasureDefinition> & {
    keep?: readonly string[]; exclude?: readonly string[]; removeFilters?: true;
  };
  if (nested) {
    return {
      kind: 'nested', measure: value.measure!, grain: [...(value.grain ?? [])],
      ...(value.timeGrain !== undefined ? { timeGrain: value.timeGrain } : {}),
      ...(value.fillTimeGrain === true ? { fillTimeGrain: true } : {}),
      then: value.then!,
    };
  }
  return {
    kind: 'total', measure: value.measure!,
    ...(value.keep !== undefined ? { keep: [...value.keep] } : { exclude: [...(value.exclude ?? [])] }),
    ...(value.removeFilters === true ? { removeFilters: true } : {}),
  };
}

export function windowCatalogMetadata(definition: MeasureKindSource): WindowCatalogMetadata {
  const grains = 'supportedGrains' in definition && definition.supportedGrains
    ? { supportedGrains: [...definition.supportedGrains] } : {};
  const multiStage = multiStageCatalogMetadata(definition);
  if (multiStage) return { ...grains, ...multiStage };
  if ('interval' in definition && definition.interval) {
    return { ...grains, kind: 'shift', measure: definition.measure, interval: { ...definition.interval }, requiresTimeRange: true };
  }
  if ('__type' in definition || definition.kind === 'window') {
    return {
      ...grains,
      kind: 'window', measure: definition.measure, requiresTimeRange: true,
      ...('trailing' in definition && definition.trailing ? { trailing: { ...definition.trailing } } : {}),
      ...('toDate' in definition && definition.toDate ? { toDate: definition.toDate } : {}),
      ...('cumulative' in definition && definition.cumulative ? { cumulative: true } : {}),
    };
  }
  return definition.requiresTimeRange ? { ...grains, requiresTimeRange: true } : grains;
}

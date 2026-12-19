import type {
  NestedMeasureDefinition,
  NestedMeasureReduction,
  TimeGrain,
  TotalMeasureDefinition,
} from '../types.js';
import { snapshotSemanticMetadata } from './semantic-metadata.js';

type MultiStageMetadata = Pick<NestedMeasureDefinition,
  'label' | 'description' | 'examples' | 'synonyms' | 'format' | 'unit' | 'currency' | 'sensitivity'>;

export interface NestedMeasureOptions extends MultiStageMetadata {
  /** Local dimensions the first stage adds to the query's grouping. */
  readonly grain?: readonly string[];
  /** Also group the first stage by the time key truncated to this grain. */
  readonly timeGrain?: TimeGrain;
  /** Count calendar buckets with no rows as 0. Needs `timeGrain` and a sum or count input. */
  readonly fillTimeGrain?: boolean;
  /** How the per-group values are reduced to the query's grouping. */
  readonly then: NestedMeasureReduction;
}

export type TotalMeasureOptions = MultiStageMetadata & {
  /**
   * Ignore the caller's filters on the dimensions this total drops (every
   * dimension but `keep`, or `exclude`), as Tableau's FIXED or Power BI's
   * ALLEXCEPT do. Tenant scope, row policies, constraints and segments still apply.
   */
  readonly removeFilters?: boolean;
} & (
  | { readonly keep: readonly string[]; readonly exclude?: never }
  | { readonly exclude: readonly string[]; readonly keep?: never }
);

function metadata(options: MultiStageMetadata) {
  return {
    ...snapshotSemanticMetadata(options),
    ...(options.label === undefined ? {} : { label: options.label }),
    ...(options.description === undefined ? {} : { description: options.description }),
  };
}

export function createNestedMeasure<const TMeasureName extends string>(
  measure: TMeasureName,
  options: NestedMeasureOptions,
): NestedMeasureDefinition<TMeasureName> {
  const { grain, timeGrain, fillTimeGrain, then } = options ?? ({} as NestedMeasureOptions);
  return {
    __type: 'nested_measure_definition',
    measure,
    grain: Array.isArray(grain) ? [...grain] : (grain as unknown as readonly string[] ?? []),
    ...(timeGrain === undefined ? {} : { timeGrain }),
    // Kept as given, so validation can name a value that is not `true`.
    ...(fillTimeGrain === undefined || fillTimeGrain === false ? {} : { fillTimeGrain: fillTimeGrain as true }),
    then,
    ...metadata(options ?? {}),
  };
}

export function createTotalMeasure<const TMeasureName extends string>(
  measure: TMeasureName,
  options: TotalMeasureOptions,
): TotalMeasureDefinition<TMeasureName> {
  const { keep, exclude, removeFilters } = options ?? ({} as TotalMeasureOptions);
  return {
    __type: 'total_measure_definition',
    measure,
    ...(keep === undefined ? {} : { keep: Array.isArray(keep) ? [...keep] : keep }),
    ...(exclude === undefined ? {} : { exclude: Array.isArray(exclude) ? [...exclude] : exclude }),
    // Kept as given, so validation can name a value that is not `true`.
    ...(removeFilters === undefined || removeFilters === false ? {} : { removeFilters: removeFilters as true }),
    ...metadata(options ?? {}),
  } as TotalMeasureDefinition<TMeasureName>;
}

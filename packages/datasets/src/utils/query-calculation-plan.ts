/**
 * Plans RFC 0026 query-scoped calculations.
 *
 * `filter`, `shift`, `window` and `formula` entries (and `compare`, which
 * expands into a shift and two formulas per measure) become measures of a
 * query-scoped view of the dataset, under reserved internal names. The
 * existing planners then compile the view exactly as they compile model-level
 * filtered, shift, window and derived measures, so every constraint they
 * enforce applies unchanged. The caller-facing names, `having`, ordering and
 * pagination are applied by an outer stage over the planned statement.
 */

import { ProtocolExpressionError, validateProtocolSemanticQuery } from '@hypequery/protocol';
import type {
  AnyDatasetInstance,
  DatasetHavingCondition,
  DatasetMeasureDefinition,
  DatasetQuery,
  ExecutionContext,
  MeasureDefinition,
  MetricOrderBy,
  ShiftMeasureDefinition,
  WindowMeasureDefinition,
} from '../types.js';
import { baseMeasureNames, derivedMeasuresView, getBaseMeasure, isMultiStageMeasure, isShiftMeasure, isWindowMeasure } from './dataset-measures.js';
import { validateShiftMeasures } from './shift-measure-validation.js';
import { validateWindowMeasures } from './window-measure-validation.js';
import { queryFilterErrors } from './query-filter-errors.js';
import { effectiveFilters } from './effective-filters.js';
import { filterLeafCount, filterLeaves } from './filter-tree.js';
import { datasetHavingErrors } from './dataset-having.js';
import { measureDependencyNames } from './measure-dependencies.js';
import { formulaMeasure, formulaReferences } from './query-calculation-formula.js';
import {
  CALCULATION_INTERNAL_PREFIX,
  calculationKind,
  calculationOutputs,
  type CalculationOutput,
} from './query-calculation-outputs.js';
import type { DatasetQueryCalculation, QueryCalculationKind, QueryNestedAggregation } from './query-calculation-types.js';

/** Base aggregations a filter calculation cannot condition, as for model-level filtered measures. */
const UNFILTERABLE = new Set(['argMax', 'argMin', 'merge']);
/** Base aggregations whose per-group values sum to the coarser group's value. */
const ADDITIVE = new Set(['sum', 'count']);
/** The remainder label `other` uses when the query names none. */
export const DEFAULT_OTHER_LABEL = 'Other';

/** `rank()` over the grouped rows. */
export interface PlannedRank {
  readonly internal: string;
  /** The inner column ranked. */
  readonly column: string;
  readonly within: readonly string[];
  readonly direction: 'asc' | 'desc';
}

/**
 * A share of total, or a total at a coarser grain (a share without the
 * division); `denominator` is set when the input is not additive, or is a
 * count totalled per period of a filled series.
 */
export interface PlannedShare {
  readonly internal: string;
  readonly column: string;
  readonly of: readonly string[];
  /** Re-aggregates the input from source rows at the `of` grain. */
  readonly denominator?: DatasetQuery;
  /**
   * The input is additive, but a filled series zero-fills its counts, so a
   * window sum cannot tell an empty period from a real zero: the total is
   * joined instead, and an empty period has none (RFC 0026).
   */
  readonly filledCount?: true;
}

/** RFC 0032: the input per `keys` ∪ grain, reduced with `then` per `keys`. */
export interface PlannedNested {
  readonly internal: string;
  /** The column the inner statement computes the input as. */
  readonly column: string;
  /** The result's grouping keys the outer stage keeps and joins on: `period` (with `by`) and the dimensions. */
  readonly keys: readonly string[];
  readonly then: QueryNestedAggregation;
  /** The inner stage: the query's rows, grouped by its dimensions and the grain. */
  readonly inner: DatasetQuery;
}

export interface PlannedOther {
  readonly dimension: string;
  readonly n: number;
  readonly measure: string;
  readonly label: string;
  /** The top-N query, before ordering and limiting, against the dataset without the rewrite. */
  readonly ranking: DatasetQuery;
}

export interface QueryCalculationPlan {
  /** The dataset with every calculation measure added under its internal name. */
  readonly dataset: AnyDatasetInstance;
  /** What the inner planners compile: no calculations, `having`, order or page. */
  readonly inner: DatasetQuery;
  readonly selectedMeasures: readonly string[];
  readonly outputs: readonly CalculationOutput[];
  readonly having: readonly DatasetHavingCondition[];
  readonly orderBy: readonly MetricOrderBy[];
  readonly limit?: number;
  readonly offset?: number;
  readonly ranks: readonly PlannedRank[];
  readonly shares: readonly PlannedShare[];
  /** Totals at a coarser grain: planned exactly as shares, without the division. */
  readonly totals: readonly PlannedShare[];
  readonly nested: readonly PlannedNested[];
  readonly limitBy?: { readonly n: number; readonly by: readonly string[] };
  readonly other?: PlannedOther;
}

export interface QueryCalculationPlanResult {
  readonly plan?: QueryCalculationPlan;
  readonly errors: readonly string[];
}

/** An earlier entry's output, as a later entry may read it. */
interface Available {
  readonly internal: string;
  readonly kind: QueryCalculationKind;
  /** Depends on a shift or window. */
  readonly timed: boolean;
  /** Per-group values sum to the coarser group's value. */
  readonly additive: boolean;
}

/** Whether a measure's per-group values sum to the coarser group's value. */
function isAdditive(measures: Readonly<Record<string, DatasetMeasureDefinition>>, name: string): boolean {
  const definition = Object.hasOwn(measures, name) ? measures[name] : undefined;
  if (isShiftMeasure(definition)) return isAdditive(measures, definition.measure);
  if (isWindowMeasure(definition)) return ADDITIVE.has(getBaseMeasure(measures, definition.measure)?.aggregation ?? '');
  const base = getBaseMeasure(measures, name);
  return base !== undefined && ADDITIVE.has(base.aggregation);
}

function entryLabel(entry: DatasetQueryCalculation, index: number): string {
  return `Calculation "${String(entry.name)}" (calculations[${index}])`;
}

/**
 * The structural rules RFC 0026 makes decidable from the query, via the
 * protocol validator. It sees the measures the query actually selects, so an
 * omitted `measures` is checked as the default selection it runs as.
 */
function envelopeErrors(query: DatasetQuery, selectedMeasures: readonly string[]): string[] {
  const probe = {
    kind: 'dataset',
    dataset: 'dataset',
    ...(query.dimensions === undefined ? {} : { dimensions: query.dimensions }),
    measures: selectedMeasures,
    ...(query.by === undefined ? {} : { by: 'day' }),
    ...(query.orderBy === undefined
      ? {}
      : { orderBy: query.orderBy.map(order => ({ field: order.field, direction: 'asc' })) }),
    ...(query.calculations === undefined ? {} : {
      calculations: query.calculations.map(entry => (
        entry !== null && typeof entry === 'object' && 'filter' in entry
          && entry.filter !== null && typeof entry.filter === 'object' && Array.isArray(entry.filter.where)
          ? {
              ...entry,
              filter: {
                ...entry.filter,
                // Values are checked against each field's type below; the
                // envelope only needs the shape and the field name.
                where: entry.filter.where.map(filter => ({
                  kind: 'comparison', operator: 'isNull', left: { kind: 'reference', name: filter?.field },
                })),
              },
            }
          : entry
      )),
    }),
    ...(query.limitBy === undefined ? {} : { limitBy: query.limitBy }),
    ...(query.other === undefined ? {} : { other: query.other }),
  };
  try {
    validateProtocolSemanticQuery(probe, { extension: 2 });
    return [];
  } catch (error) {
    if (error instanceof ProtocolExpressionError) {
      return [`Invalid query calculations at ${error.path} (${error.code})${envelopeHint(error.path, query)}.`];
    }
    throw error;
  }
}

/** A plain-language reason for the envelope failures a caller most often hits. */
function envelopeHint(path: string, query: DatasetQuery): string {
  if (query.by === undefined && /^\$\.calculations\[\d+\]\.(shift|window|compare)$/.test(path)) {
    return ': shift, window and compare calculations require "by"';
  }
  if (path === '$.limitBy' && (query.orderBy?.length ?? 0) === 0) return ': limitBy requires a non-empty orderBy';
  if (/\.(measure|args\[\d+\]|measures\[\d+\])$/.test(path)) {
    return ': the input must be a selected measure or an earlier calculation of a kind this one accepts';
  }
  return '';
}

class CalculationPlanner {
  readonly errors: string[] = [];
  private readonly available = new Map<string, Available>();
  private readonly added: Record<string, DatasetMeasureDefinition> = {};
  readonly ranks: PlannedRank[] = [];
  readonly shares: PlannedShare[] = [];
  readonly totals: PlannedShare[] = [];
  readonly nested: PlannedNested[] = [];

  constructor(
    private readonly ds: AnyDatasetInstance,
    private readonly query: DatasetQuery,
    private readonly context: ExecutionContext | undefined,
  ) {}

  /** The measures of the view: the dataset's, plus every calculation measure. */
  get measures(): Record<string, DatasetMeasureDefinition> {
    return { ...this.ds.measures, ...this.added };
  }

  /**
   * A reference to an earlier output, or to a measure the dataset publishes.
   * The envelope has already refused forward references, earlier outputs of a
   * kind this entry does not accept, relationship measures, and unselected
   * measures where an entry reads selected ones; what is left is the contract.
   */
  private input(name: string, label: string): { internal: string; timed: boolean; additive: boolean } | undefined {
    const earlier = this.available.get(name);
    if (earlier !== undefined) return { internal: earlier.internal, timed: earlier.timed, additive: earlier.additive };
    if (!Object.hasOwn(this.ds.measures, name)) {
      this.errors.push(`${label} reads unknown measure "${name}".`);
      return undefined;
    }
    const timed = measureDependencyNames(this.ds.measures, [name])
      .some(dependency => isShiftMeasure(this.ds.measures[dependency]) || isWindowMeasure(this.ds.measures[dependency]));
    return { internal: name, timed, additive: isAdditive(this.ds.measures, name) };
  }

  private add(
    internal: string,
    definition: DatasetMeasureDefinition,
    publicName: string,
    kind: QueryCalculationKind,
    timed: boolean,
    additive = isAdditive({ ...this.measures, [internal]: definition }, internal),
  ): void {
    this.added[internal] = definition;
    this.available.set(publicName, { internal, kind, timed, additive });
  }

  plan(entry: DatasetQueryCalculation, index: number): void {
    const label = entryLabel(entry, index);
    const kind = calculationKind(entry)!;
    const internal = `${CALCULATION_INTERNAL_PREFIX}${index}`;
    switch (kind) {
      case 'filter': return this.filter(entry as Extract<DatasetQueryCalculation, { filter: unknown }>, internal, label);
      case 'shift': return this.shift(entry as Extract<DatasetQueryCalculation, { shift: unknown }>, internal, label);
      case 'window': return this.window(entry as Extract<DatasetQueryCalculation, { window: unknown }>, internal, label);
      case 'formula': return this.formula(entry as Extract<DatasetQueryCalculation, { formula: unknown }>, internal, label);
      case 'compare': return this.compare(entry as Extract<DatasetQueryCalculation, { compare: unknown }>, internal, label);
      case 'rank': return this.rank(entry as Extract<DatasetQueryCalculation, { rank: unknown }>, internal, label);
      case 'share': {
        const { share } = entry as Extract<DatasetQueryCalculation, { share: unknown }>;
        return this.coarser('share', entry.name, share.measure, share.of, internal, label, this.shares);
      }
      case 'total': {
        const { total } = entry as Extract<DatasetQueryCalculation, { total: unknown }>;
        return this.coarser('total', entry.name, total.measure, total.of, internal, label, this.totals);
      }
      case 'nested': return this.nest(entry as Extract<DatasetQueryCalculation, { nested: unknown }>, internal, label);
    }
  }

  private filter(entry: Extract<DatasetQueryCalculation, { filter: unknown }>, internal: string, label: string): void {
    const { measure, where } = entry.filter;
    const input = this.input(measure, label);
    if (input === undefined) return;
    const base = getBaseMeasure(this.ds.measures, measure);
    if (base === undefined) {
      this.errors.push(`${label} must filter a base measure; "${measure}" is not one.`);
      return;
    }
    if (UNFILTERABLE.has(base.aggregation)) {
      this.errors.push(`${label} cannot filter "${measure}": ${base.aggregation} measures do not accept filters.`);
      return;
    }
    const filters = effectiveFilters(this.ds);
    for (const filter of where) {
      const field = Object.hasOwn(filters, filter.field) ? filters[filter.field]!.field : undefined;
      if (field !== undefined && this.ds.dimensions[field]?.fieldType === 'timestamp') {
        this.errors.push(`${label} cannot compare time field "${filter.field}"; bound time with the query's filters.`);
      }
    }
    this.errors.push(...queryFilterErrors(this.ds, where, this.context).map(error => `${label}: ${error}`));
    const definition: MeasureDefinition = { ...base, filters: [...(base.filters ?? []), ...where.map(filter => ({ ...filter }))] };
    this.add(internal, definition, entry.name, 'filter', false);
  }

  private shift(entry: Extract<DatasetQueryCalculation, { shift: unknown }>, internal: string, label: string): void {
    const { measure, amount, unit } = entry.shift;
    const input = this.input(measure, label);
    if (input === undefined) return;
    if (input.timed) {
      this.errors.push(`${label} cannot shift "${measure}", which already depends on a shift or window.`);
      return;
    }
    const definition: ShiftMeasureDefinition = {
      __type: 'shift_measure_definition', measure: input.internal, interval: { amount, unit },
    };
    this.add(internal, definition, entry.name, 'shift', true);
  }

  private window(entry: Extract<DatasetQueryCalculation, { window: unknown }>, internal: string, label: string): void {
    const { measure } = entry.window;
    const input = this.input(measure, label);
    if (input === undefined) return;
    // RFC 0034: a trailing or to-date window re-evaluates a nested or total
    // measure over each window's rows. A running one has no bounded rows.
    const multiStage = isMultiStageMeasure(this.measures[input.internal]);
    if (multiStage && entry.window.cumulative !== undefined) {
      this.errors.push(`${label} cannot run a cumulative window over "${measure}": a nested or total measure is re-evaluated over each window's rows, and a running window has no bounded start.`);
      return;
    }
    if (getBaseMeasure(this.measures, input.internal) === undefined && !multiStage) {
      this.errors.push(`${label} must window a base measure (or a nested or total measure); "${measure}" is not one.`);
      return;
    }
    const mode = entry.window.trailing !== undefined
      ? { trailing: { ...entry.window.trailing } }
      : entry.window.toDate !== undefined ? { toDate: entry.window.toDate } : { cumulative: true as const };
    const definition = { __type: 'window_measure_definition', measure: input.internal, ...mode } as WindowMeasureDefinition;
    this.add(internal, definition, entry.name, 'window', true);
  }

  private formula(entry: Extract<DatasetQueryCalculation, { formula: unknown }>, internal: string, label: string): void {
    const resolved = new Map<string, string>();
    let timed = false;
    for (const name of formulaReferences(entry.formula)) {
      const input = this.input(name, label);
      if (input === undefined) return;
      resolved.set(name, input.internal);
      timed ||= input.timed;
    }
    this.add(internal, formulaMeasure(entry.formula, name => resolved.get(name) ?? name), entry.name, 'formula', timed, false);
  }

  private compare(entry: Extract<DatasetQueryCalculation, { compare: unknown }>, internal: string, label: string): void {
    const { to, measures } = entry.compare;
    // The envelope requires `by` for every compare.
    const unit = to === 'previousYear' ? 'year' : this.query.by!;
    measures.forEach((measure, at) => {
      const input = this.input(measure, label);
      if (input === undefined) return;
      if (input.timed) {
        this.errors.push(`${label} cannot compare "${measure}", which already depends on a shift or window.`);
        return;
      }
      const base = `${internal}_${at}`;
      const previous = `${base}_previous`;
      this.add(previous, { __type: 'shift_measure_definition', measure: input.internal, interval: { amount: 1, unit } },
        `${measure}_previous`, 'compare', true);
      const read = (name: string) => (name === 'previous' ? previous : input.internal);
      // A difference of additive values is additive; a ratio never is.
      this.add(`${base}_change`, formulaMeasure({ op: 'subtract', args: ['current', 'previous'] }, read),
        `${measure}_change`, 'compare', true, input.additive);
      this.add(`${base}_change_pct`, formulaMeasure({ op: 'percentChange', args: ['current', 'previous'] }, read),
        `${measure}_change_pct`, 'compare', true, false);
    });
  }

  private rank(entry: Extract<DatasetQueryCalculation, { rank: unknown }>, internal: string, label: string): void {
    const input = this.input(entry.rank.measure, label);
    if (input === undefined) return;
    this.ranks.push({
      internal, column: input.internal, within: [...(entry.rank.within ?? [])], direction: entry.rank.direction ?? 'desc',
    });
    this.available.set(entry.name, { internal, kind: 'rank', timed: input.timed, additive: false });
  }

  /**
   * The query's rows as a further statement reads them: the same filters,
   * segments, time key and zone, never paged, ordered, conditioned or filled.
   * A filled period has no source rows, so it is joined as NULL.
   */
  private sourceRows(): DatasetQuery {
    const { calculations: _c, limitBy: _l, other: _o, having: _h, orderBy: _ob, limit: _li, offset: _of, by: _by, dimensions: _d, fill: _fill, measures: _m, ...rest } = this.query;
    return rest;
  }

  /** `share` and `total`: the input's value at the coarser grain `of`. */
  private coarser(
    kind: 'share' | 'total',
    name: string,
    measure: string,
    ofInput: readonly string[] | undefined,
    internal: string,
    label: string,
    into: PlannedShare[],
  ): void {
    const input = this.input(measure, label);
    if (input === undefined) return;
    const of = [...(ofInput ?? [])];
    this.available.set(name, { internal, kind, timed: input.timed, additive: false });
    // A filled series (RFC 0029) gives a count 0 in a period with no source
    // rows. Summed per period, those zeros would make an empty period's total
    // 0 rather than NULL, so such a total is re-aggregated and joined. A share
    // needs no join: its zero denominator already gives NULL.
    const filledCount = kind === 'total' && this.query.fill === true && this.query.by !== undefined
      && of.includes('period') && !input.timed
      && getBaseMeasure(this.measures, input.internal)?.aggregation === 'count';
    if (input.additive && !filledCount) {
      into.push({ internal, column: input.internal, of });
      return;
    }
    // Never approximate: a non-additive input is re-aggregated from source
    // rows at the coarser grain, which a shift or window has no form for here.
    if (input.timed) {
      this.errors.push(`${label} cannot ${kind} "${measure}": it is not additive and depends on a shift or window, `
        + 'so its total at a coarser grain cannot be computed exactly.');
      return;
    }
    // `period` is the time bucket only when `by` makes one; otherwise it is an
    // ordinary dimension and the denominator groups by it like any other.
    const bucketed = this.query.by !== undefined && of.includes('period');
    into.push({
      internal,
      column: input.internal,
      of,
      denominator: {
        ...this.sourceRows(),
        dimensions: bucketed ? of.filter(key => key !== 'period') : of,
        ...(bucketed ? { by: this.query.by } : {}),
        measures: [input.internal],
      },
      ...(filledCount ? { filledCount: true as const } : {}),
    });
  }

  /** RFC 0032: the input per dimensions ∪ grain, reduced per dimensions in the outer stage. */
  private nest(entry: Extract<DatasetQueryCalculation, { nested: unknown }>, internal: string, label: string): void {
    const { measure, grain, then } = entry.nested;
    const input = this.input(measure, label);
    if (input === undefined) return;
    this.available.set(entry.name, { internal, kind: 'nested', timed: false, additive: false });
    if (input.timed) {
      this.errors.push(`${label} cannot nest "${measure}": it depends on a shift or window, which has no value per grain group.`);
      return;
    }
    const dimensions = [...(this.query.dimensions ?? [])];
    const inner = [...dimensions, ...grain.filter(name => !dimensions.includes(name))];
    this.nested.push({
      internal,
      column: input.internal,
      keys: [...(this.query.by === undefined ? [] : ['period']), ...dimensions],
      then,
      inner: {
        ...this.sourceRows(),
        dimensions: inner,
        ...(this.query.by === undefined ? {} : { by: this.query.by }),
        measures: [input.internal],
      },
    });
  }

  other(): PlannedOther | undefined {
    const other = this.query.other;
    if (other === undefined) return undefined;
    const label = '"other"';
    const fields = [
      ...(this.query.dimensions ?? []), ...(this.query.measures ?? []),
      // Every comparison of a filter tree (RFC 0029), however deeply grouped.
      ...filterLeaves(this.query.filters).map(filter => filter.field), ...(this.query.orderBy ?? []).map(order => order.field),
    ];
    if (fields.some(field => field.includes('.'))) {
      this.errors.push(`${label} cannot be combined with relationship fields; it regroups a local dimension.`);
      return undefined;
    }
    if (this.ds.dimensions[other.dimension]?.fieldType !== 'string') {
      this.errors.push(`${label} groups a string dimension; "${other.dimension}" is not one.`);
      return undefined;
    }
    const definition = Object.hasOwn(this.ds.measures, other.measure) ? this.ds.measures[other.measure] : undefined;
    if (definition === undefined) {
      this.errors.push(`${label} ranks by unknown measure "${other.measure}".`);
      return undefined;
    }
    const dependencies = measureDependencyNames(this.ds.measures, [other.measure]);
    const timed = dependencies.some(name => isShiftMeasure(this.ds.measures[name]) || isWindowMeasure(this.ds.measures[name]));
    if (timed) {
      this.errors.push(`${label} cannot rank by "${other.measure}", which depends on a shift or window.`);
      return undefined;
    }
    if (dependencies.some(name => isMultiStageMeasure(this.ds.measures[name]))) {
      this.errors.push(`${label} cannot rank by "${other.measure}", which depends on a nested or total measure.`);
      return undefined;
    }
    // The ranking spans the whole range, unbucketed and unfilled.
    const rest = this.sourceRows();
    return {
      dimension: other.dimension,
      n: other.n,
      measure: other.measure,
      label: other.label ?? DEFAULT_OTHER_LABEL,
      ranking: { ...rest, dimensions: [other.dimension], measures: [other.measure] },
    };
  }
}

/** Replaces internal names in planner messages with the names the caller wrote. */
function publicMessage(message: string, outputs: readonly CalculationOutput[]): string {
  return [...outputs]
    .sort((left, right) => right.internal.length - left.internal.length)
    .reduce((text, output) => text.split(output.internal).join(output.name), message);
}

/** Plans a dataset query that carries calculations, `limitBy` or `other`. */
export function planQueryCalculations(
  ds: AnyDatasetInstance,
  query: DatasetQuery,
  context?: ExecutionContext,
): QueryCalculationPlanResult {
  const selectedMeasures = query.measures ?? baseMeasureNames(ds.measures);
  const errors = envelopeErrors(query, selectedMeasures);
  if (errors.length > 0) return { errors };

  const reserved = [...Object.keys(ds.measures), ...Object.keys(ds.dimensions)]
    .filter(name => name.startsWith(CALCULATION_INTERNAL_PREFIX));
  if (reserved.length > 0) {
    return {
      errors: [`Dataset "${ds.name}" declares ${reserved.map(name => `"${name}"`).join(', ')}; `
        + `the "${CALCULATION_INTERNAL_PREFIX}" prefix is reserved for query calculations.`],
    };
  }

  const planner = new CalculationPlanner(ds, query, context);
  (query.calculations ?? []).forEach((entry, index) => planner.plan(entry, index));
  const other = planner.other();
  if (planner.errors.length > 0) {
    return { errors: planner.errors };
  }

  const outputs = calculationOutputs(query);
  const measures = planner.measures;
  const view: AnyDatasetInstance = { ...ds, measures, derivedMeasures: derivedMeasuresView(measures) };
  try {
    validateShiftMeasures(ds.name, view.timeKey, measures);
    validateWindowMeasures(ds.name, view.timeKey, measures, { multiStageInputs: true });
  } catch (error) {
    return { errors: [publicMessage((error as Error).message, outputs)] };
  }

  const {
    calculations: _calculations, limitBy: _limitBy, other: _other,
    having: _having, orderBy: _orderBy, limit: _limit, offset: _offset,
    ...rest
  } = query;
  // Rank, share, total and nested are computed over the inner rows, not by the planners.
  const staged = new Set<QueryCalculationKind>(['rank', 'share', 'total', 'nested']);
  const planned = outputs.filter(output => !staged.has(output.kind));
  const inner: DatasetQuery = { ...rest, measures: [...selectedMeasures, ...planned.map(output => output.internal)] };

  const outerErrors = outerStageErrors(ds, query, selectedMeasures, outputs);
  if (outerErrors.length > 0) return { errors: outerErrors };

  return {
    errors: [],
    plan: {
      dataset: view,
      inner,
      selectedMeasures,
      outputs,
      having: query.having ?? [],
      orderBy: query.orderBy ?? [],
      ...(query.limit === undefined ? {} : { limit: query.limit }),
      ...(query.offset === undefined ? {} : { offset: query.offset }),
      ranks: planner.ranks,
      shares: planner.shares,
      totals: planner.totals,
      nested: planner.nested,
      ...(query.limitBy === undefined ? {} : { limitBy: { n: query.limitBy.n, by: [...query.limitBy.by] } }),
      ...(other === undefined ? {} : { other }),
    },
  };
}

/** `having`, `orderBy` and the limits that span calculation outputs. */
function outerStageErrors(
  ds: AnyDatasetInstance,
  query: DatasetQuery,
  selectedMeasures: readonly string[],
  outputs: readonly CalculationOutput[],
): string[] {
  const errors: string[] = [];
  const outputNames = outputs.map(output => output.name);
  const values = [...selectedMeasures, ...outputNames];
  // Validated as if every output were a selected measure of the base dataset,
  // which is what an outer-stage condition reads.
  // The outer stage runs after every planner, so time-measure queries accept
  // `having` here even though the grouped planners refuse it.
  errors.push(...datasetHavingErrors(ds, { ...query, measures: [] }, values));
  const orderable = new Set([...(query.dimensions ?? []), ...values, ...(query.by ? ['period'] : [])]);
  const unknown = (query.orderBy ?? []).map(order => order.field).filter(field => !orderable.has(field));
  if (unknown.length > 0) {
    errors.push(`Unknown orderBy fields: ${unknown.join(', ')}. Available: ${[...orderable].join(', ')}`);
  }
  const maxMeasures = ds.limits?.maxMeasures;
  if (maxMeasures && values.length > maxMeasures) {
    errors.push(`Too many measures and calculation outputs: ${values.length} (max ${maxMeasures})`);
  }
  const maxFilters = ds.limits?.maxFilters;
  // RFC 0029: a filter tree costs its comparisons; and/or/not groups cost nothing.
  const predicates = filterLeafCount(query.filters) + (query.having?.length ?? 0)
    + (query.calculations ?? []).reduce((count, entry) => (
      count + ('filter' in entry && Array.isArray(entry.filter?.where) ? entry.filter.where.length : 0)
    ), 0);
  if (maxFilters && predicates > maxFilters) {
    errors.push(`Too many filters, having conditions and filter-calculation conditions: ${predicates} (max ${maxFilters})`);
  }
  return errors;
}

/** Maps internal names in planner errors back to the caller's names. */
export function publicCalculationErrors(errors: readonly string[], outputs: readonly CalculationOutput[]): string[] {
  return errors.map(error => publicMessage(error, outputs));
}

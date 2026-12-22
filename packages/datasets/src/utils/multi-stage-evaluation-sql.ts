/**
 * Grouped evaluation of measures over one scoped row population (RFC 0034).
 *
 * Every value here is computed from `rows`, a CTE the caller has already
 * scoped: tenant predicate, row policies, enforced constraints, filters and
 * segments are applied before any stage reads it. Each stage reads either
 * `rows` or another stage's output, never the source table, so no stage can
 * see a row outside the caller's scope.
 *
 * A measure evaluated at a grouping X yields one row per group of X found in
 * `rows`, with the group's key columns and `_hq_value`:
 *
 * - a base measure aggregates the group's rows;
 * - a nested measure evaluates its input at X plus its grain (and time
 *   bucket), then reduces those values to X with `then`;
 * - a total measure evaluates its input at the part of X it keeps, and
 *   repeats that value on every group of X;
 * - a derived measure evaluates each input at X and applies its formula.
 */

import type { DatasetSqlDialectRules } from '../dataset-sql-dialect.js';
import type { DatasetMeasureDefinition, MeasureDefinition, TimeGrain } from '../types.js';
import { getDerivedMeasure, isNestedMeasure, isTotalMeasure } from './dataset-measures.js';
import { derivedExpressionSql } from './derived-measure-sql.js';
import type { TimeMeasureSqlBase } from './time-measure-source-sql.js';
import { addBucketsSql } from './time-bucket-step-sql.js';

/** One grouping key: a column of `rows`, or an expression over one. */
export interface StageKey {
  /** Identity: `d:<dimension>`, `g:<dimension>`, `period` or `t:<grain>`. */
  readonly id: string;
  /** The output column every stage names it by. */
  readonly alias: string;
  /** SQL reading the key from a row of `rows`. */
  readonly expression: string;
  /** The dimension it groups by, for `keep` and `exclude`; absent for time keys. */
  readonly dimension?: string;
  /** A time key holding the start of a bucket of this grain, which narrows a filled time grain's range. */
  readonly bucket?: TimeGrain;
}

/**
 * The time range a filled time grain counts calendar buckets in, as SQL over
 * a stage row aliased `s`: `join` brings the bounds into scope.
 */
export interface MultiStageFillRange {
  readonly join: string;
  readonly lower: string;
  readonly upper: string;
  readonly upperInclusive: string;
}

export interface MultiStageRowSource {
  /** The scoped rows: a CTE name. */
  readonly rows: string;
  /** Base measure value and arg columns of `rows`, by measure name. */
  readonly bases: ReadonlyMap<string, TimeMeasureSqlBase>;
  /** The key a grain dimension groups by. */
  grainKey(dimension: string): StageKey;
  /** The key a time grain groups by; needs `_hq_time` on `rows`. */
  timeKey(grain: TimeGrain): StageKey;
  /** The bounded range for `fillTimeGrain`; absent when the query has none. */
  fillRange?(): MultiStageFillRange | undefined;
  /**
   * RFC 0034 `removeFilters`: the rows a total reads, scoped like `rows` but
   * without the caller's filters it ignores. `cte` is set the first time, for
   * the evaluator to emit before the stage that reads it.
   */
  rowsForTotal?(measure: string, rows: string): { readonly rows: string; readonly cte?: string };
}

export const STAGE_VALUE = '_hq_value';

export class MultiStageEvaluator {
  readonly ctes: string[] = [];
  private readonly memo = new Map<string, string>();
  private readonly groupsMemo = new Map<string, string>();
  private next = 0;

  constructor(
    private readonly dialect: DatasetSqlDialectRules,
    private readonly measures: Readonly<Record<string, DatasetMeasureDefinition>>,
    private readonly source: MultiStageRowSource,
    /** Distinguishes this evaluator's CTE names from any other's in the statement. */
    private readonly prefix: string,
  ) {}

  /** The CTE holding `name` at grouping `keys`: key aliases and `_hq_value`. */
  evaluate(name: string, keys: readonly StageKey[], rows: string = this.source.rows): string {
    const memoKey = `${name}@${keys.map(key => key.id).sort().join(',')}@${rows}`;
    const known = this.memo.get(memoKey);
    if (known !== undefined) return known;
    const cte = this.build(name, keys, rows);
    this.memo.set(memoKey, cte);
    return cte;
  }

  /** Every group of `keys` the rows hold, once each. */
  groups(keys: readonly StageKey[], rows: string = this.source.rows): string {
    const memoKey = `${keys.map(key => key.id).sort().join(',')}@${rows}`;
    const known = this.groupsMemo.get(memoKey);
    if (known !== undefined) return known;
    const name = this.name('groups');
    // With no keys there is exactly one group, as an aggregate without GROUP BY has.
    this.ctes.push(keys.length === 0
      ? `${name} AS (SELECT 1 AS _hq_one)`
      : `${name} AS (SELECT ${keys.map(key => `${key.expression} AS ${key.alias}`).join(', ')} FROM ${rows}${this.groupBy(keys)})`);
    this.groupsMemo.set(memoKey, name);
    return name;
  }

  private name(kind: string): string {
    return `${this.prefix}_${kind}${this.next++}`;
  }

  private groupBy(keys: readonly StageKey[]): string {
    return keys.length === 0 ? '' : ` GROUP BY ${keys.map(key => key.alias).join(', ')}`;
  }

  /** Columns a stage's output reads its keys by. */
  private keyColumns(keys: readonly StageKey[], table?: string): string {
    return keys.map(key => `${table === undefined ? '' : `${table}.`}${key.alias} AS ${key.alias}`).join(', ');
  }

  /** Join `table` as `alias` onto `left` on `keys`, NULL keys matching. */
  private joinOn(left: string, table: string, alias: string, keys: readonly StageKey[]): string {
    if (keys.length === 0) return `CROSS JOIN ${table} AS ${alias}`;
    const on = keys.map(key => this.dialect.isNotDistinctFrom(`${left}.${key.alias}`, `${alias}.${key.alias}`));
    return `LEFT JOIN ${table} AS ${alias} ON ${on.join(' AND ')}`;
  }

  private build(name: string, keys: readonly StageKey[], rows: string): string {
    const definition = Object.hasOwn(this.measures, name) ? this.measures[name] : undefined;
    const base = this.source.bases.get(name);
    if (base) return this.base(base, keys, rows);
    if (isNestedMeasure(definition)) {
      const inner = withKeys(keys, [
        ...definition.grain.map(dimension => this.source.grainKey(dimension)),
        ...(definition.timeGrain === undefined ? [] : [this.source.timeKey(definition.timeGrain)]),
      ]);
      const values = this.evaluate(definition.measure, inner, rows);
      if (definition.fillTimeGrain === true && definition.timeGrain !== undefined) {
        return this.filled(definition.then, definition.timeGrain, values, keys, inner.filter(key => (
          key.dimension !== undefined && !keys.some(existing => existing.id === key.id)
        )));
      }
      const cte = this.name('nested');
      const reduced = this.dialect.toNullable(this.dialect.reaggregate(definition.then, STAGE_VALUE));
      const columns = keys.length === 0 ? '' : `${keys.map(key => key.alias).join(', ')}, `;
      this.ctes.push(`${cte} AS (SELECT ${columns}${reduced} AS ${STAGE_VALUE} FROM ${values}${this.groupBy(keys)})`);
      return cte;
    }
    if (isTotalMeasure(definition)) {
      // Time keys are always kept; `keep` and `exclude` name dimensions.
      const kept = keys.filter(key => key.dimension === undefined
        || (definition.keep !== undefined ? definition.keep.includes(key.dimension) : !(definition.exclude ?? []).includes(key.dimension)));
      // With `removeFilters`, the input is evaluated over rows without the
      // caller's filters on the dimensions the total drops.
      let read = rows;
      if (definition.removeFilters === true) {
        // From the reader's rows, so a chained total never restores a removed filter.
        const unfiltered = this.source.rowsForTotal?.(name, rows);
        if (unfiltered === undefined) throw new Error(`Total measure "${name}" needs rows without the caller's filters.`);
        if (unfiltered.cte !== undefined) this.ctes.push(unfiltered.cte);
        read = unfiltered.rows;
      }
      if (kept.length === keys.length && read === rows) return this.evaluate(definition.measure, keys, rows);
      const values = this.evaluate(definition.measure, kept, read);
      const groups = this.groups(keys, rows);
      const cte = this.name('total');
      const columns = keys.length === 0 ? '' : `${this.keyColumns(keys, 'g')}, `;
      this.ctes.push(`${cte} AS (SELECT ${columns}t.${STAGE_VALUE} AS ${STAGE_VALUE} FROM ${groups} AS g ${this.joinOn('g', values, 't', kept)})`);
      return cte;
    }
    const derived = getDerivedMeasure(this.measures as Record<string, DatasetMeasureDefinition>, name);
    if (derived) {
      const inputs = [...new Set(Object.values(derived.uses))];
      const groups = this.groups(keys, rows);
      const joins = inputs.map((input, index) => this.joinOn('g', this.evaluate(input, keys, rows), `u${index}`, keys));
      const formula = derivedExpressionSql(this.dialect, derived, input => `u${inputs.indexOf(input)}.${STAGE_VALUE}`);
      const cte = this.name('formula');
      const columns = keys.length === 0 ? '' : `${this.keyColumns(keys, 'g')}, `;
      this.ctes.push(`${cte} AS (SELECT ${columns}${formula} AS ${STAGE_VALUE} FROM ${groups} AS g ${joins.join(' ')})`);
      return cte;
    }
    throw new Error(`Measure "${name}" has no value per group in a multi-stage plan.`);
  }

  /**
   * A nested measure whose empty calendar buckets count as 0: every grain
   * group × time bucket of the range that has no rows contributes a 0, so
   * `avg` divides by the calendar's bucket count and `min`/`max` see the 0.
   */
  private filled(
    then: string,
    grain: TimeGrain,
    values: string,
    keys: readonly StageKey[],
    grainKeys: readonly StageKey[],
  ): string {
    const range = this.source.fillRange?.();
    if (range === undefined) throw new Error('A filled time grain needs one bounded time range.');
    const { dialect } = this;
    const stats = this.name('fillstats');
    const columns = keys.length === 0 ? '' : `${keys.map(key => key.alias).join(', ')}, `;
    // Spelled through the dialect: rows present, and distinct grain groups among them.
    const present = dialect.windowAggregate({ aggregation: 'count' } as MeasureDefinition, '*', '');
    const groups = grainKeys.length === 0 ? '1'
      : dialect.windowAggregate({ aggregation: 'countDistinct' } as MeasureDefinition, dialect.packRow(grainKeys.map(key => key.alias)), '');
    this.ctes.push(`${stats} AS (SELECT ${columns}${dialect.reaggregate('sum', STAGE_VALUE)} AS _hq_sum, `
      + `${dialect.reaggregate('min', STAGE_VALUE)} AS _hq_min, ${dialect.reaggregate('max', STAGE_VALUE)} AS _hq_max, `
      + `${present} AS _hq_present, ${groups} AS _hq_groups FROM ${values}${this.groupBy(keys)})`);
    // Narrow the range to each enclosing time bucket the grouping holds.
    let lower = range.lower;
    let upper = range.upper;
    let upperInclusive = range.upperInclusive;
    for (const key of keys) {
      if (key.bucket === undefined) continue;
      const end = addBucketsSql(dialect, `s.${key.alias}`, 1, key.bucket);
      upperInclusive = `(${upperInclusive} AND ${upper} < ${end})`;
      lower = dialect.greatest(lower, `s.${key.alias}`);
      upper = dialect.least(upper, end);
    }
    const last = dialect.truncateTime(upper, grain);
    const span = `${dialect.timeDiff(grain, dialect.truncateTime(lower, grain), last)} + ${dialect.ifElse(`${upperInclusive} OR ${upper} > ${last}`, '1', '0')}`;
    const calendar = `(${dialect.greatest('0', span)} * s._hq_groups)`;
    const missing = `s._hq_present < ${calendar}`;
    const reduced = then === 'sum' ? 's._hq_sum'
      : then === 'avg' ? dialect.formulaBinary('divide', 's._hq_sum', dialect.formulaFunction('nullIfZero', [calendar]))
        : then === 'min' ? dialect.ifElse(missing, dialect.least('s._hq_min', '0'), 's._hq_min')
          : dialect.ifElse(missing, dialect.greatest('s._hq_max', '0'), 's._hq_max');
    const cte = this.name('filled');
    const keyColumns = keys.length === 0 ? '' : `${this.keyColumns(keys, 's')}, `;
    this.ctes.push(`${cte} AS (SELECT ${keyColumns}${dialect.toNullable(reduced)} AS ${STAGE_VALUE} FROM ${stats} AS s ${range.join})`);
    return cte;
  }

  private base(base: TimeMeasureSqlBase, keys: readonly StageKey[], rows: string): string {
    const cte = this.name('base');
    const aggregate = this.dialect.toNullable(this.dialect.windowAggregate(base.definition, base.value, base.arg));
    const columns = keys.length === 0 ? '' : `${keys.map(key => `${key.expression} AS ${key.alias}`).join(', ')}, `;
    this.ctes.push(`${cte} AS (SELECT ${columns}${aggregate} AS ${STAGE_VALUE} FROM ${rows}${this.groupBy(keys)})`);
    return cte;
  }
}

/** `keys` followed by each of `extra` not already among them, by identity. */
export function withKeys(keys: readonly StageKey[], extra: readonly StageKey[]): StageKey[] {
  const result = [...keys];
  for (const key of extra) if (!result.some(existing => existing.id === key.id)) result.push(key);
  return result;
}

import type { DatasetSqlDialectRules } from '../dataset-sql-dialect.js';
import type { MeasureEvaluationContext } from './measure-evaluation-graph.js';
import type { TimeMeasureAxis } from './time-measure-axis.js';
import { calendarShiftAtFineGrain } from './shift-measure-grains.js';
import { calendarBucketGuardSql } from './time-axis-calendar-guard.js';
import { shiftWallTimeGuardSql } from './shift-wall-time-sql.js';
import { anchoredCalendarShiftSql } from './calendar-shift-sql.js';
import { addBucketsSql } from './time-bucket-step-sql.js';
import { isSubDayTimeGrain } from './portable-grains.js';

/** Keep output coordinates separate from each shifted evaluation interval. */
export function timeMeasureContextCtes(dialect: DatasetSqlDialectRules, contexts: readonly MeasureEvaluationContext[], axis: TimeMeasureAxis): string[] {
  const end = addBucketsSql(dialect, '_hq_period', 1, axis.grain);
  const root = `_hq_context0 AS (SELECT _hq_period, _hq_period AS _hq_eval_period, ${end} AS _hq_eval_end, ${dialect.greatest('_hq_period', '_hq_lower')} AS _hq_eval_lower, ${dialect.least(end, '_hq_upper')} AS _hq_eval_upper, (_hq_period > _hq_lower OR ${dialect.booleanLiteral(axis.lowerInclusive)}) AS _hq_lower_inclusive, (_hq_upper < ${end} AND ${dialect.booleanLiteral(axis.upperInclusive)}) AS _hq_upper_inclusive FROM _hq_series CROSS JOIN _hq_bounds)`;
  return [root, ...contexts.slice(1).map(context => {
    const interval = context.interval!;
    const calendar = calendarShiftAtFineGrain(interval, axis.grain);
    const shift = (value: string) => dialect.subtractTime(`p.${value}`, interval.amount, interval.unit);
    // Partial bounds stay inside the shifted bucket; see anchoredCalendarShiftSql.
    const shiftBound = (value: string) => calendar
      ? anchoredCalendarShiftSql(dialect, `p.${value}`, 'p._hq_eval_period', interval)
      : shift(value);
    const period = shift('_hq_eval_period');
    // A shortened hour bucket (fractional offset change) keeps its real width; see shiftRangeSql.
    const wholeBucketEnd = dialect.addTime(period, 1, axis.grain);
    const length = dialect.timeDiff('minute', 'p._hq_eval_period', 'p._hq_eval_end');
    const calendarEnd = isSubDayTimeGrain(axis.grain) ? dialect.least(wholeBucketEnd, dialect.addTime(period, length, 'minute')) : wholeBucketEnd;
    const shiftedEnd = calendar ? calendarEnd : shift('_hq_eval_end');
    const upper = dialect.ifElse('p._hq_eval_upper = p._hq_eval_end', shiftedEnd, shiftBound('_hq_eval_upper'));
    return `_hq_context${context.id} AS (SELECT p._hq_period, ${period} AS _hq_eval_period, ${shiftedEnd} AS _hq_eval_end, ${shiftBound('_hq_eval_lower')} AS _hq_eval_lower, ${upper} AS _hq_eval_upper, p._hq_lower_inclusive, p._hq_upper_inclusive FROM _hq_context${context.parent} AS p)`;
  })];
}

export function timeMeasureContextGuard(dialect: DatasetSqlDialectRules, context: MeasureEvaluationContext, axis: TimeMeasureAxis): string {
  const guard = calendarBucketGuardSql(dialect, '_hq_eval_period', '1', axis.grain);
  const wallTimeGuard = context.interval === undefined ? '0' : shiftWallTimeGuardSql(
    dialect, context.interval, axis.grain, `_hq_context${context.parent} AS p`,
    'p._hq_eval_period', 'p._hq_eval_lower', 'p._hq_eval_upper', 'p._hq_eval_end',
  );
  return `(SELECT coalesce(max(${guard}), 0) FROM _hq_context${context.id}) + ${wallTimeGuard}`;
}

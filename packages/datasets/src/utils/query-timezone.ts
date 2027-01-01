import type { DatasetSqlDialectRules } from '../dataset-sql-dialect.js';
import type { AnyDatasetInstance } from '../types.js';
import type { BareColumnPredicate, PlannedFilter, PlannedFilterOperator } from './filter-predicate-tree.js';
import { resolveDimensionFieldType, resolveFilterFieldType } from './filter-field-type.js';
import { dstWallClockInstant, instantWallClock, localReadingWithOffset, parseTimestampInstant } from './timestamp-instants.js';
import { mixedInstantListError } from '../validation.js';
import { comparisonOperand } from './comparison-operand.js';
import { datasetTimeKeys } from './dataset-time-keys.js';

/** Named zones only: reject fixed offsets, invalid zones, and SQL fragments. */
export function isQueryTimezone(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 100
    || !/^[A-Za-z][A-Za-z0-9._+-]*(?:\/[A-Za-z0-9._+-]+)*$/.test(value)) return false;
  try {
    new Intl.DateTimeFormat('en', { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

export function queryTimezoneErrors(timezone: unknown): string[] {
  return timezone === undefined || isQueryTimezone(timezone)
    ? [] : ['Invalid timezone: use an IANA name such as UTC or America/New_York.'];
}

/** The validated canonical IANA name of a query timezone (UTC when omitted). */
export function canonicalTimezone(timezone: string | undefined): string {
  timezone ??= 'UTC';
  const errors = queryTimezoneErrors(timezone);
  if (errors.length) throw new Error(errors[0]);
  const resolved = new Intl.DateTimeFormat('en', { timeZone: timezone }).resolvedOptions().timeZone;
  // ICU can resolve a current IANA name to a legacy link (Asia/Kathmandu → Asia/Katmandu) that a
  // database's tzdata may lack, so keep the caller's spelling unless it differs only in case.
  return resolved.toLowerCase() === timezone.toLowerCase() ? resolved : timezone;
}

/** The canonical IANA name a query zone is rendered as; `UTC` when absent. */
export function queryTimezoneName(timezone: string | undefined): string {
  return canonicalTimezone(timezone);
}

/** Conversion preserves timestamp instants and interprets Date values as local dates. */
export function queryTimeSql(dialect: DatasetSqlDialectRules, expression: string, timezone: string | undefined): string {
  return dialect.toQueryTimezone(expression, canonicalTimezone(timezone));
}

/** True when a local filter field reads one of the dataset's time-axis columns. */
export function isTimeKeyFilter(ds: AnyDatasetInstance, field: string): boolean {
  if (!ds.timeKey || field.includes('.')) return false;
  const resolved = ds.filters[field]?.field ?? field;
  const column = ds.dimensions[resolved]?.column ?? resolved;
  return datasetTimeKeys(ds).some(timeKey => (ds.dimensions[timeKey]?.column ?? timeKey) === column);
}

/** Apply the query zone to time-key predicates, including semantic filter aliases. */
export function queryTimeFilterSql(
  dialect: DatasetSqlDialectRules,
  ds: AnyDatasetInstance, field: string, expression: string, timezone: string | undefined,
): string {
  return isTimeKeyFilter(ds, field) ? queryTimeSql(dialect, expression, timezone) : expression;
}

/** One `where` call: the column side, its operator, and the value to bind. */
export interface QueryTimePredicate {
  /** The column side of the predicate, converted to a zone when the value needs one. */
  readonly expression: string;
  readonly operator: PlannedFilterOperator;
  /** The value to bind, with instants rewritten to the wall clock of that zone. */
  readonly value: unknown;
  /**
   * The same predicate with the column left bare and each bound value
   * converted instead, when the dialect can spell it (`queryTimeValue`).
   */
  readonly bareColumn?: BareColumnPredicate;
}


export interface QueryTimeFilterOptions {
  /**
   * How `filter.field` names its dimension. Caller filters (`'filter'`, the
   * default) go through the dataset's filter aliases and read the time key in
   * the query zone. Segment filters (`'dimension'`) name a dimension directly
   * and keep the column's own zone for offset-free values.
   */
  readonly field?: 'filter' | 'dimension';
}

const INSTANT_ZONE = 'UTC';

/**
 * The `where` predicates for one filter under the query zone.
 *
 * A timestamp value carrying `Z` or an offset is an instant, which ClickHouse
 * cannot read as a DateTime64 literal. Such a value is rewritten to its UTC
 * wall clock and compared against the column converted to UTC, where no wall
 * clock is ambiguous, so the comparison stays exact in every query zone.
 * Offset-free values keep the predicate they had: the query zone for a
 * caller filter on the time key, the column's own zone otherwise.
 *
 * A range or exclusion list mixing both kinds splits into one predicate per
 * kind, so an instant bound never loses its offset to a local one. A mixed
 * `in` list cannot split (its members are alternatives, and predicates only
 * combine with AND), so it is rejected rather than read in one zone that
 * changes a member's meaning. Non-timestamp fields and `like` patterns are
 * bound unchanged.
 */
export function queryTimeFilter(
  dialect: DatasetSqlDialectRules,
  ds: AnyDatasetInstance,
  filter: PlannedFilter,
  fieldSql: string,
  timezone: string | undefined,
  options: QueryTimeFilterOptions = {},
): QueryTimePredicate[] {
  const expression = comparisonOperand(fieldSql);
  const callerFilter = options.field !== 'dimension';
  const fieldType = callerFilter
    ? resolveFilterFieldType(ds, filter.field)
    : resolveDimensionFieldType(ds, filter.field);
  const timeKey = callerFilter && isTimeKeyFilter(ds, filter.field);
  const localExpression = timeKey ? queryTimeSql(dialect, expression, timezone) : expression;
  // A bare column compared with converted values keeps an index usable. Only
  // base fields: a probe cannot read a joined relationship's columns.
  const probe = () => `(SELECT ${expression} FROM ${dialect.quoteQualifiedName(ds.source)} LIMIT 0)`;
  const bare = (zone: string) => dialect.queryTimeValue && !filter.field.includes('.')
    ? {
      column: expression,
      convert: (placeholder: string) => dialect.queryTimeValue!(placeholder, zone, probe()),
    }
    : undefined;
  // A local reading inside a DST repeat or gap names no single instant; read
  // it as ClickHouse does, so every engine compares the same rows.
  const withOffset = timeKey && fieldType === 'timestamp' ? dialect.queryTimeValueWithOffset : undefined;
  if (timeKey && fieldType === 'timestamp' && !withOffset) {
    const zone = canonicalTimezone(timezone);
    const spell = (value: unknown) => dstWallClockInstant(value, zone) ?? value;
    const values = filter.value;
    let rewritten = Array.isArray(values) ? values.map(spell) : spell(values);
    // IN needs one comparison zone. A DST rewrite must not turn a valid
    // all-local list into a mixture of local readings and instants.
    if (filter.operator === 'in' && Array.isArray(values) && Array.isArray(rewritten)
      && rewritten.some(parseTimestampInstant) && !values.some(parseTimestampInstant)) {
      rewritten = values.map(value => dstWallClockInstant(value, zone, true) ?? value);
    }
    filter = { ...filter, value: rewritten };
  }
  if (fieldType !== 'timestamp' || filter.operator === 'like' || filter.operator === 'notLike'
    || filter.operator === 'isNull' || filter.operator === 'isNotNull') {
    return [{ expression: localExpression, operator: filter.operator, value: filter.value }];
  }
  const local = (operator: PlannedFilterOperator, value: unknown): QueryTimePredicate => {
    const predicate = { expression: localExpression, operator, value };
    if (!timeKey) return predicate;
    const zone = canonicalTimezone(timezone);
    const items = Array.isArray(value) ? value : [value];
    // Resolve only the local half of mixed bounds. Every member of a list
    // uses the same SQL conversion, including readings outside the transition.
    if (withOffset && items.some(item => dstWallClockInstant(item, zone))) {
      const resolved = items.map(item => localReadingWithOffset(item, zone) ?? item);
      return {
        ...predicate, value: Array.isArray(value) ? resolved : resolved[0],
        bareColumn: { column: expression, convert: placeholder => withOffset(placeholder, probe()) },
      };
    }
    return { ...predicate, bareColumn: bare(zone) };
  };
  const values = Array.isArray(filter.value) ? filter.value : [filter.value];
  const instants = values.map(parseTimestampInstant);

  if (!instants.some(Boolean)) return [local(filter.operator, filter.value)];

  const instantExpression = dialect.toQueryTimezone(expression, INSTANT_ZONE);
  const instantBare = bare(INSTANT_ZONE);
  const instantPredicate = (operator: PlannedFilterOperator, value: unknown): QueryTimePredicate => ({
    expression: instantExpression, operator, value, ...(instantBare ? { bareColumn: instantBare } : {}),
  });
  const rewrite = (zone: string) => values.map((value, index) => {
    const instant = instants[index];
    return instant ? instantWallClock(instant, zone) : value;
  });
  if (instants.every(Boolean)) {
    const rewritten = rewrite(INSTANT_ZONE);
    return [instantPredicate(filter.operator, Array.isArray(filter.value) ? rewritten : rewritten[0])];
  }

  switch (filter.operator) {
    case 'between': {
      const bound = (index: number, operator: PlannedFilterOperator): QueryTimePredicate => instants[index]
        ? instantPredicate(operator, instantWallClock(instants[index]!, INSTANT_ZONE))
        : local(operator, values[index]);
      return [bound(0, 'gte'), bound(1, 'lte')];
    }
    case 'notIn':
      return [
        local('notIn', values.filter((_, index) => !instants[index])),
        instantPredicate('notIn', rewrite(INSTANT_ZONE).filter((_, index) => instants[index])),
      ];
    default:
      throw new Error(mixedInstantListError(filter.field));
  }
}

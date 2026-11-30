/**
 * The RFC 0026 outer stage over a planned statement.
 *
 * 1. Window layer: `rank`, `share`, `total` and `nested` over the grouped
 *    rows, before anything filters them, so each is of every group the
 *    filters select. A non-additive share or total joins its denominator,
 *    re-aggregated from source rows at the coarser grain; a nested
 *    calculation joins its inner stage reduced to the result's grain (NULL
 *    keys match in both).
 * 2. Output layer: names every calculation output as the caller wrote it,
 *    then `having`, ordering, `limitBy` and pagination.
 * 3. `other`'s top-N list, as a CTE every inner statement can read.
 */

import type { DatasetSqlDialectRules } from '../dataset-sql-dialect.js';
import type { DatasetQuery } from '../types.js';
import { datasetHavingSql } from './dataset-having.js';
import { semanticOrderDirection } from './semantic-query-syntax.js';
import type { PlannedStatement, RenderedStatement } from './statement-parameters.js';
import type { PlannedShare, QueryCalculationPlan } from './query-calculation-plan.js';
import type { QueryNestedAggregation } from './query-calculation-types.js';

/** The CTE `other` reads its top-N values from. */
export const OTHER_TOP_CTE = '_hq_other_top';
const INNER = '_hq_calc';
const WINDOWED = '_hq_calc_windowed';
const TOTAL = '_hq_total';
/** Prefix of a joined statement's key columns. */
const JOIN_KEY = '_hq_key_';
/** The SQL aggregate each `nested.then` reduces with. */
const NESTED_AGGREGATES: Readonly<Record<QueryNestedAggregation, string>> = Object.freeze({
  sum: 'sum', avg: 'avg', min: 'min', max: 'max',
});

export interface CalculationStageStatements {
  /** Each non-additive share's or total's denominator statement, by its internal name. */
  readonly denominators: ReadonlyMap<string, RenderedStatement>;
  /** Each nested calculation's inner statement, by its internal name. */
  readonly nested?: ReadonlyMap<string, RenderedStatement>;
  /** `other`'s top-N statement. */
  readonly otherTop?: RenderedStatement;
}

function windowLayer(
  plan: QueryCalculationPlan,
  inner: PlannedStatement,
  dialect: DatasetSqlDialectRules,
  statements: CalculationStageStatements,
): string {
  if (plan.ranks.length + plan.shares.length + plan.totals.length + plan.nested.length === 0) return inner.text;
  const quote = dialect.quoteIdentifier;
  const column = (name: string) => `${quote(INNER)}.${quote(name)}`;
  const partition = (names: readonly string[]) => (
    names.length === 0 ? '' : `PARTITION BY ${names.map(column).join(', ')} `
  );
  const nullIfZero = (sql: string) => dialect.formulaFunction('nullIfZero', [sql]);
  // Through the dialect, so an engine that truncates integer division can fix it in one place.
  const divide = (left: string, right: string) => dialect.formulaBinary('divide', left, right);
  const projections = [`${quote(INNER)}.*`];
  const joins: string[] = [];
  for (const rank of plan.ranks) {
    const order = `${column(rank.column)} ${rank.direction === 'asc' ? 'ASC' : 'DESC'} NULLS LAST`;
    projections.push(`rank() OVER (${partition(rank.within)}ORDER BY ${order}) AS ${quote(rank.internal)}`);
  }
  /**
   * A joined statement's keys, renamed so no joined column shares a name with
   * an inner one: with more than one join, ClickHouse qualifies duplicate
   * names in `_hq_calc.*`, and the outer stage could no longer read them.
   */
  const joinKeys = (keys: readonly string[]) => keys.map((name, at) => `${quote(name)} AS ${quote(`${JOIN_KEY}${at}`)}`);
  /**
   * Joins a statement selecting `joinKeys(keys)` and `_hq_total`, matching keys
   * NULL-safely; returns the value. Each statement selects `_hq_total` through
   * `toNullable`, so a row with no match (a filled period) reads NULL whatever
   * `join_use_nulls` is, rather than the type's default.
   */
  const join = (alias: string, keys: readonly string[], select: string): string => {
    joins.push(keys.length === 0
      ? ` CROSS JOIN (${select}) AS ${quote(alias)}`
      : ` LEFT JOIN (${select}) AS ${quote(alias)} ON ${keys.map((name, at) => (
        `isNotDistinctFrom(${column(name)}, ${quote(alias)}.${quote(`${JOIN_KEY}${at}`)})`
      )).join(' AND ')}`);
    return `${quote(alias)}.${quote(TOTAL)}`;
  };
  /** The input at the coarser grain `of`: a window sum when additive, else its joined denominator. */
  const coarser = (entry: PlannedShare, prefix: string): string => {
    const denominator = statements.denominators.get(entry.internal);
    if (denominator === undefined) return `sum(${column(entry.column)}) OVER (${partition(entry.of).trimEnd()})`;
    const marker = inner.parameters.embed(denominator);
    const select = `SELECT ${[...joinKeys(entry.of), `${dialect.toNullable(quote(entry.column))} AS ${quote(TOTAL)}`].join(', ')} FROM (${marker}) AS ${quote('_hq_share_source')}`;
    return join(`${prefix}${entry.internal}`, entry.of, select);
  };
  for (const share of plan.shares) {
    projections.push(`${divide(column(share.column), nullIfZero(coarser(share, '_hq_share_')))} AS ${quote(share.internal)}`);
  }
  for (const total of plan.totals) {
    projections.push(`${coarser(total, '_hq_total_')} AS ${quote(total.internal)}`);
  }
  for (const nested of plan.nested) {
    const statement = statements.nested?.get(nested.internal);
    if (statement === undefined) throw new Error(`No inner statement for nested calculation ${nested.internal}.`);
    const marker = inner.parameters.embed(statement);
    const keys = nested.keys.map(name => quote(name));
    // RFC 0032: reduce the per-grain values to the result's grain.
    const value = dialect.toNullable(`${NESTED_AGGREGATES[nested.then]}(${quote(nested.column)})`);
    const select = `SELECT ${[...joinKeys(nested.keys), `${value} AS ${quote(TOTAL)}`].join(', ')} `
      + `FROM (${marker}) AS ${quote('_hq_nested_source')}${keys.length === 0 ? '' : ` GROUP BY ${keys.join(', ')}`}`;
    projections.push(`${join(`_hq_nested_${nested.internal}`, nested.keys, select)} AS ${quote(nested.internal)}`);
  }
  return `SELECT ${projections.join(', ')} FROM (${inner.text}) AS ${quote(INNER)}${joins.join('')}`;
}

export function buildCalculationStageSql(
  query: DatasetQuery,
  plan: QueryCalculationPlan,
  inner: PlannedStatement,
  dialect: DatasetSqlDialectRules,
  executionLimit: number | undefined,
  statements: CalculationStageStatements = { denominators: new Map() },
): PlannedStatement {
  const quote = dialect.quoteIdentifier;
  const internal = new Map(plan.outputs.map(output => [output.name, output.internal]));
  const column = (name: string) => quote(internal.get(name) ?? name);

  const projections = [
    ...(query.by ? [quote('period')] : []),
    ...(query.dimensions ?? []).map(dimension => quote(dimension)),
    ...plan.selectedMeasures.map(measure => quote(measure)),
    ...plan.outputs.map(output => `${quote(output.internal)} AS ${quote(output.name)}`),
  ];
  const source = windowLayer(plan, inner, dialect, statements);
  const from = source === inner.text ? INNER : WINDOWED;
  let text = `SELECT ${projections.join(', ')} FROM (${source}) AS ${quote(from)}`;
  // Conditions read the inner columns rather than output aliases, so they
  // stay valid on dialects that do not resolve aliases in WHERE.
  if (plan.having.length > 0) {
    text += ` WHERE ${datasetHavingSql([...plan.having], column, inner.parameters)}`;
  }
  const order = plan.orderBy.length > 0
    ? plan.orderBy
    : query.by ? [{ field: 'period', direction: 'asc' as const }] : [];
  if (order.length > 0) {
    text += ` ORDER BY ${order.map(item => dialect.orderTerm(column(item.field), semanticOrderDirection(item.direction))).join(', ')}`;
  }
  if (plan.limitBy !== undefined) {
    text += ` LIMIT ${plan.limitBy.n} BY ${plan.limitBy.by.map(name => quote(name)).join(', ')}`;
  }
  text += dialect.paginate(executionLimit ?? plan.limit, plan.offset);
  return withOtherTop({ text, parameters: inner.parameters }, statements.otherTop, dialect);
}

/**
 * Gives a statement `other`'s top-N list as a CTE every nested statement can
 * read. Each statement of the family that reads the rewritten dimension needs
 * it: the outer stage and the time planner's axis preflight alike.
 */
export function withOtherTop(
  statement: PlannedStatement,
  otherTop: RenderedStatement | undefined,
  dialect: DatasetSqlDialectRules,
): PlannedStatement {
  if (otherTop === undefined) return statement;
  const quote = dialect.quoteIdentifier;
  // A statement with its own WITH list is read as a subquery under ours.
  const body = /^WITH\s/.test(statement.text)
    ? `SELECT * FROM (${statement.text}) AS ${quote('_hq_with_other')}`
    : statement.text;
  return {
    text: `WITH ${quote(OTHER_TOP_CTE)} AS (${statement.parameters.embed(otherTop)}) ${body}`,
    parameters: statement.parameters,
  };
}

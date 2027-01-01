import { filterLeaves } from './filter-tree.js';
import { joinAlias } from './join-alias.js';
import { relationshipKeys } from './relationship-keys.js';
import type { RelationshipKey } from '../types.js';
import { relationshipJoinSource } from './relationship-measure-sql.js';
import type { DatasetSqlDialectRules } from '../dataset-sql-dialect.js';
import { clickhouseDatasetSqlDialect } from './clickhouse-dataset-sql-dialect.js';
import { resolveRelationshipReference } from './relationship-measures.js';
import { joinsWithinTenant } from './tenant-runtime.js';
import { datasetQueryMeasureFilterFields } from './measure-filter-relationships.js';
/**
 * Query-builder-path planning for to-one relationship joins.
 *
 * When a dataset/metric query references relationship-qualified fields
 * (`<relationship>.<field>`), the builder path aliases the joined target with
 * the relationship name, table-qualifies base columns with the base source
 * name, and aliases joined selections back to their quoted qualified name. When
 * no qualified field is referenced, no context is produced and the builder path
 * behaves exactly as before.
 *
 * Every joined target is a projection carrying a match marker (see
 * `relationshipJoinSource`), and every joined dimension or filter reads through
 * it: a base row without a match yields NULL for the target's columns
 * regardless of the engine's `join_use_nulls` setting, so a missing or
 * other-tenant target never surfaces as `''`/`0` and never passes a `neq`
 * filter. This mirrors the Python planner.
 */

import type {
  AnyDatasetInstance,
  DatasetQuery,
  ExecutionContext,
  MetricQuery,
} from '../types.js';
import type { QueryBuilderLike } from '../query-builder-protocol.js';
import { datasetRowScope, runtimeConstraints, type RowScopePredicate } from './row-scope.js';
import { isQualifiedField, resolveQualifiedField } from './relationship-fields.js';

export interface ResolvedBuilderJoin {
  /** Relationship name. */
  relationship: string;
  /** The joined table's SQL alias: the relationship name, quoted where the dialect needs it. */
  alias: string;
  /** Joined source: the target projected with its match marker. */
  source: string;
  /** Column of `source` that is non-null only when the target matched. */
  matchMarker: string;
  keys?: readonly RelationshipKey[];
  /** Base join column (unqualified). */
  from: string;
  /** Target join column (unqualified). */
  to: string;
  /** The target's own row scope (RFC 0020), applied in the join condition. */
  scope: RowScopePredicate[];
  /** The target is read with `FINAL` (RFC 0021), so the query needs the PREWHERE pin. */
  final: boolean;
}

export interface RelationshipBuilderContext {
  baseSource: string;
  joins: ResolvedBuilderJoin[];
  joinByRelationship: Map<string, ResolvedBuilderJoin>;
  /** Dialect the join sources and match guards were rendered with. */
  dialect: DatasetSqlDialectRules;
  /** `baseSource` is a join alias (a relationship), not a physical source path. */
  baseIsAlias?: boolean;
}

type QueryLike = Pick<DatasetQuery & MetricQuery, 'dimensions' | 'filters' | 'orderBy'> & Pick<DatasetQuery, 'measures'>;

/**
 * Builds the join context for a query, or returns undefined when neither the
 * query, the fixed filters of the measures it computes, nor the call's
 * enforced constraints reference a relationship-qualified field. Validation
 * runs first, so any qualified name that fails to resolve here is skipped
 * defensively.
 *
 * `measureFilterFields` are the relationship fields the computed measures'
 * fixed filters read. They default to a dataset query's (its selected
 * measures, or every base measure when omitted); a metric query passes its
 * metric's, and a statement that computes no measure passes `[]`.
 */
export function buildRelationshipBuilderContext(
  ds: AnyDatasetInstance,
  query: QueryLike,
  context?: ExecutionContext,
  dialect: DatasetSqlDialectRules = clickhouseDatasetSqlDialect,
  measureFilterFields: readonly string[] = datasetQueryMeasureFilterFields(ds, query),
): RelationshipBuilderContext | undefined {
  const referenced = [
    ...(query.dimensions ?? []),
    ...(query.measures ?? []),
    ...filterLeaves(query.filters).map((filter) => filter.field),
    ...(query.orderBy ?? []).map((order) => order.field),
    ...runtimeConstraints(context).map((constraint) => constraint.field),
  ].filter(isQualifiedField);
  // A measure filter names a target dimension, never a relationship measure.
  const filterFields = measureFilterFields.filter(isQualifiedField);

  if (referenced.length === 0 && filterFields.length === 0) {
    return undefined;
  }

  const joinByRelationship = new Map<string, ResolvedBuilderJoin>();
  const resolutions = [
    ...referenced.map(name => resolveRelationshipReference(ds, name, query.measures)),
    ...filterFields.map(name => resolveQualifiedField(ds, name)),
  ];

  for (const resolution of resolutions) {
    if (!resolution || !resolution.resolved) {
      continue;
    }
    const { relationshipName, relationship, target } = resolution.resolved;
    if (joinByRelationship.has(relationshipName)) {
      continue;
    }
    const measureNames = (query.measures ?? [])
      .filter(name => name.startsWith(`${relationshipName}.`))
      .map(name => name.slice(relationshipName.length + 1));
    const authoredKeys = relationshipKeys(relationship);
    // Under a scope of several tenants, a key reused by another tenant must not match.
    const keys = joinsWithinTenant(ds, target, context)
      ? [...authoredKeys, { from: ds.tenantKey as string, to: target.tenantKey as string }]
      : authoredKeys;
    const projected = relationshipJoinSource(target, keys.map(key => key.to), measureNames, dialect);
    joinByRelationship.set(relationshipName, {
      relationship: relationshipName,
      alias: joinAlias(relationshipName, dialect),
      source: projected.source,
      matchMarker: projected.marker,
      from: relationship.from,
      to: relationship.to,
      keys,
      scope: datasetRowScope(target, context),
      final: Boolean(target.rowResolution),
    });
  }

  return {
    baseSource: ds.source,
    joins: Array.from(joinByRelationship.values()),
    joinByRelationship,
    dialect,
  };
}

/**
 * Qualifies a base physical column with the base source. Always qualified:
 * ClickHouse resolves an output alias before a column of the same name, so a
 * bare `status` could read a dimension aliased `status`, and a bare `amount`
 * inside another aggregate could read a measure aliased `amount`.
 */
export function qualifyBaseColumn(
  ctx: RelationshipBuilderContext | undefined,
  column: string,
  source: string,
  dialect: DatasetSqlDialectRules,
): string {
  // A join alias is already spelled for the dialect; quoting it again would rename it.
  return ctx?.baseIsAlias
    ? `${ctx.baseSource}.${dialect.columnReference(column)}`
    : dialect.columnReference(column, ctx ? ctx.baseSource : source);
}

/**
 * Resolves a relationship-qualified field to a null-guarded SQL expression:
 * the target column when the join matched, NULL otherwise
 * (`if(isNotNull(<relationship>.<marker>), <relationship>.<column>, NULL)`).
 * Throws if the name cannot be resolved, which should be unreachable after
 * validation.
 *
 * Without the guard, ClickHouse fills unmatched LEFT JOIN columns with type
 * defaults unless `join_use_nulls` is on, so an order without a customer would
 * group under `''` and pass a `neq` filter. The guard makes the planner's
 * documented NULL semantics hold whatever the server setting.
 */
export function resolveQualifiedExpression(
  ds: AnyDatasetInstance,
  name: string,
  ctx: RelationshipBuilderContext,
): string {
  const resolution = resolveQualifiedField(ds, name);
  if (!resolution || !resolution.resolved) {
    throw new Error(resolution?.error ?? `Cannot resolve relationship field "${name}".`);
  }
  const { relationshipName, targetColumn } = resolution.resolved;
  const join = ctx.joinByRelationship.get(relationshipName);
  if (!join) {
    throw new Error(`Relationship "${relationshipName}" referenced by "${name}" was not planned as a join.`);
  }
  const { dialect } = ctx;
  const matched = dialect.isNotNull(`${join.alias}.${join.matchMarker}`);
  return dialect.ifElse(matched, `${join.alias}.${dialect.columnReference(targetColumn)}`, 'NULL');
}

/**
 * Applies each relationship join to the builder as a single-match LEFT JOIN
 * (`leftAnyJoin`, e.g. ClickHouse `LEFT ANY JOIN`), scoping the joined rows
 * with the target's own row scope: an out-of-scope target row behaves exactly
 * like a missing one.
 *
 * A builder without `leftAnyJoin` is refused rather than downgraded to a plain
 * `leftJoin`: duplicate target keys would fan out base rows and silently
 * inflate every aggregate in the query.
 */
export function applyRelationshipJoins(
  qb: QueryBuilderLike,
  ctx: RelationshipBuilderContext | undefined,
): QueryBuilderLike {
  if (!ctx) {
    return qb;
  }
  for (const join of ctx.joins) {
    if (!qb.leftAnyJoin) {
      throw new Error(
        `Relationship "${join.relationship}" cannot be joined: the query builder does not implement ` +
        'leftAnyJoin (a single-match LEFT JOIN such as ClickHouse "LEFT ANY JOIN"). A plain leftJoin ' +
        'would fan out duplicate target keys and inflate aggregates, so relationship-qualified fields ' +
        'are unavailable with this builder.',
      );
    }
    const conditions = join.scope.map(predicate => ({
      column: `${join.alias}.${ctx.dialect.columnReference(predicate.column)}`,
      operator: predicate.operator,
      value: predicate.value,
    }));
    // A single condition keeps the object form older builders accept.
    const scope = conditions.length > 1 ? conditions : conditions[0];
    if (join.keys && join.keys.length > 1) {
      // Key-pair form; @hypequery/clickhouse >= 2.13.0.
      const pairs = join.keys.map(key =>
        [ctx.dialect.columnReference(key.from, ctx.baseSource), `${join.alias}.${ctx.dialect.columnReference(key.to)}`] as const);
      qb = qb.leftAnyJoin(join.source, [pairs[0], ...pairs.slice(1)], join.alias, scope);
      continue;
    }
    qb = qb.leftAnyJoin(
      join.source,
      ctx.dialect.columnReference(join.from, ctx.baseSource),
      `${join.alias}.${ctx.dialect.columnReference(join.to)}`,
      join.alias,
      scope,
    );
  }
  return qb;
}

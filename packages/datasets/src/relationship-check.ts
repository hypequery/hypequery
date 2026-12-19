/**
 * Verifies declared to-one relationships against the data.
 *
 * `belongsTo` and `hasOne` are declarations: nothing at query time proves the
 * target join column is unique. Relationship joins are single-match, so a
 * duplicate key cannot inflate an aggregate, but the join then takes an
 * arbitrary one of the matching rows and grouped values drift without any
 * error. `checkRelationships` counts rows and distinct keys on each target so a
 * mis-declaration is caught in CI or at deploy time rather than in a report.
 *
 * @example
 * ```ts
 * const result = await checkRelationships(Orders, { queryBuilder: db });
 * if (!result.ok) {
 *   throw new Error(result.issues.map((issue) => issue.message).join('\n'));
 * }
 * ```
 */

import { datasetSourceBuilder } from './utils/dataset-source.js';
import { assertTableSource } from './utils/sql-dataset-source.js';
import type { AnyDatasetInstance, ExecutionContext } from './types.js';
import { toQueryBuilderFactory, type QueryBuilderFactoryInput } from './query-builder-protocol.js';
import { joinsWithinTenant, validateTenantRuntime } from './utils/tenant-runtime.js';
import { applyRowScope, datasetRowScope } from './utils/row-scope.js';
import { resolveDatasetSqlDialect } from './utils/dataset-sql-dialect.js';
import {
  listToOneRelationships,
  readCount,
  relationshipKeyIssue,
  type RelationshipKeyIssue,
} from './utils/relationship-key-check.js';

export type { RelationshipKeyIssue } from './utils/relationship-key-check.js';

export interface CheckRelationshipsOptions {
  /** Query builder factory used to count target keys. */
  queryBuilder: QueryBuilderFactoryInput;
  /**
   * Runtime context. A tenant-scoped target is checked within the runtime
   * tenant, the same scope its join uses, so it requires tenant runtime.
   */
  context?: ExecutionContext;
  /** Restrict the check to these to-one relationship names. */
  relationships?: readonly string[];
}

export interface CheckRelationshipsResult {
  /** True when every checked relationship has a unique target key. */
  ok: boolean;
  /** Relationship names that were checked. */
  checked: string[];
  issues: RelationshipKeyIssue[];
}

const ROWS_ALIAS = '__hq_rows';
const KEYS_ALIAS = '__hq_keys';

/**
 * Checks that the target join key of each `belongsTo` and `hasOne`
 * relationship on `ds` is unique. NULL keys are ignored because they never
 * match a join; a composite key is ignored when any component is NULL.
 * `hasMany` relationships are skipped.
 */
export async function checkRelationships(
  ds: AnyDatasetInstance,
  options: CheckRelationshipsOptions,
): Promise<CheckRelationshipsResult> {
  const factory = toQueryBuilderFactory(options.queryBuilder);
  const dialect = resolveDatasetSqlDialect(factory);
  const entries = listToOneRelationships(ds, options.relationships);
  const issues: RelationshipKeyIssue[] = [];

  for (const entry of entries) {
    const tenantError = validateTenantRuntime(entry.target, options.context);
    if (tenantError) {
      throw new Error(`Cannot check relationship "${entry.relationship}": ${tenantError}`);
    }

    // Joins then match keys within each tenant, so a key reused by another
    // tenant is not a duplicate; count (key, tenant) pairs instead.
    const distinctColumns = joinsWithinTenant(ds, entry.target, options.context)
      ? [...(entry.columns ?? [entry.column]), entry.target.tenantKey as string]
      : entry.columns;
    assertTableSource(entry.target, 'a relationship target');
    const column = (name: string) => dialect.columnReference(name);
    let qb = datasetSourceBuilder(factory, entry.target)
      .count(column(entry.column), ROWS_ALIAS)
      .countDistinct(distinctColumns ? dialect.packRow(distinctColumns.map(column)) : column(entry.column), KEYS_ALIAS);
    // count() skips a NULL key but a packed row counts it, so filter NULL keys
    // out of both: under a multi-tenant scope one would cancel a duplicate.
    for (const name of entry.columns ?? [entry.column]) qb = qb.where(column(name), 'isNotNull', undefined);
    qb = applyRowScope(qb, datasetRowScope(entry.target, options.context));

    const [row] = await qb.execute<Record<string, unknown>>({
      abortSignal: options.context?.abortSignal,
    });
    const issue = relationshipKeyIssue(entry, readCount(row?.[ROWS_ALIAS]), readCount(row?.[KEYS_ALIAS]));
    if (issue) {
      issues.push(issue);
    }
  }

  return {
    ok: issues.length === 0,
    checked: entries.map((entry) => entry.relationship),
    issues,
  };
}

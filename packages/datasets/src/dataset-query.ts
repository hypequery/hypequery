import type { AnyDatasetInstance, DatasetQuery, DatasetQueryResult, ExecutionContext } from './types.js';
import type { QueryBuilderFactoryLike } from './query-builder-protocol.js';
import type { StatementCostCollector } from './utils/query-cost.js';
import type { ValidationResult } from './validation.js';
import { validateDatasetQueryInput } from './utils/dataset-query-validation.js';
import { prepareDatasetQuery } from './utils/compile-dataset-query.js';
import { toDatasetQueryResult } from './utils/dataset-query-result.js';

// Preserve the shipped builder helper while keeping compilation helpers focused.
export { buildDatasetQueryBuilder } from './utils/build-dataset-query-builder.js';

export interface DatasetQueryExecutionOptions {
  builderFactory: QueryBuilderFactoryLike;
  context?: ExecutionContext;
  /**
   * Overrides the SQL `LIMIT` without affecting validation (which still uses
   * `query.limit`). Used to over-fetch one row for pagination's `hasMore`.
   */
  executionLimit?: number;
  /** Internal: the grouped subquery is unordered; the derived outer query orders results. */
  skipDefaultOrderBy?: boolean;
  /**
   * Internal: the time-measure series budget when the planned statement is
   * unpaged and an outer stage applies `query.limit` (RFC 0026 calculations).
   */
  seriesLimit?: number;
  /**
   * Internal: select `period` as the engine's bucket, before its wall-clock
   * rendering, for an outer statement that joins, partitions or sorts on it
   * and renders it last. A DST fall-back repeats a wall-clock hour; the
   * buckets stay distinct and in order.
   */
  periodAsBucket?: boolean;
  /** Internal: collects what each statement cost, for `meta.cost`. */
  costs?: StatementCostCollector;
}

export function validateDatasetQuery(
  ds: AnyDatasetInstance,
  query: DatasetQuery,
  context?: ExecutionContext,
): ValidationResult {
  return validateDatasetQueryInput(ds, query, context);
}

export async function runDatasetQuery(
  ds: AnyDatasetInstance,
  query: DatasetQuery,
  options: DatasetQueryExecutionOptions,
): Promise<DatasetQueryResult> {
  const start = Date.now();
  const prepared = prepareDatasetQuery(ds, query, options);
  const rows = await prepared.execute();
  return toDatasetQueryResult(rows, {
    dataset: ds,
    query: prepared.compilation.query,
    sql: prepared.compilation.sql,
    timingMs: Date.now() - start,
    context: options.context,
  });
}

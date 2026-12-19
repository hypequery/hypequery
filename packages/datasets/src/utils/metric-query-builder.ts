import { scopedDatasetSource } from './scoped-dataset-source.js';
import { semanticQuerySyntaxErrors } from './semantic-query-syntax.js';
/** Metric SQL compilation; factory selection and execution belong to the client. */
import { resolveDatasetSqlDialect } from './dataset-sql-dialect.js';
import { assertRawSqlForDialect } from './raw-sql-dialect-check.js';
import type { MetricRef, MetricQuery, ExecutionContext, TimeGrain } from '../types.js';
import type { QueryBuilderFactoryLike, QueryBuilderLike } from '../query-builder-protocol.js';
import {
  applyAggregationSpec,
  appendOrderLimitOffset,
  buildDimensionSelectionPlan,
  resolveDimensionExpression,
  resolveFilterField,
} from '../query-planner.js';
import { queryTimeFilter } from './query-timezone.js';
import { applyFilterTree, applyWherePredicate } from './filter-predicate-tree.js';
import { filterLeaves } from './filter-tree.js';
import { isTenantScopedFilter } from './metric-handle.js';
import { buildRelationshipBuilderContext } from './relationship-builder-plan.js';
import { metricMeasureFilterFields } from './measure-filter-relationships.js';
import { segmentFilters } from './segments.js';
import { datasetOnTimeKey } from './dataset-time-keys.js';
import type { AggregationSpec, AnyDatasetInstance } from '../types.js';

export function buildMetricQueryBuilder(
  ref: MetricRef,
  spec: AggregationSpec,
  dataset: AnyDatasetInstance,
  query: MetricQuery,
  grain: TimeGrain | undefined,
  builderFactory: QueryBuilderFactoryLike,
  context?: ExecutionContext,
): QueryBuilderLike {
  const syntaxErrors = semanticQuerySyntaxErrors(query);
  if (syntaxErrors.length) throw new Error(syntaxErrors.join('; '));
  const ds = datasetOnTimeKey(dataset, query.timeKey);
  const dialect = resolveDatasetSqlDialect(builderFactory);
  assertRawSqlForDialect(ds, dialect);
  const joinCtx = buildRelationshipBuilderContext(ds, query, context, dialect, metricMeasureFilterFields(ds, spec));
  let qb: QueryBuilderLike = scopedDatasetSource({ builderFactory, ds, context, joinCtx, dialect, timezone: query.timezone });
  const { selectParts, groupByParts } = buildDimensionSelectionPlan(
    ds,
    query.dimensions ?? [],
    grain,
    joinCtx,
    query.timezone,
    dialect,
  );

  if (selectParts.length > 0) {
    qb = qb.select(selectParts);
  }

  // Group before aggregating: the builder only infers GROUP BY when none is
  // set, and cannot infer it from quoted aliases.
  if (groupByParts.length > 0) {
    qb = qb.groupBy(groupByParts);
  }
  qb = applyAggregationSpec(qb, ds, spec, ref.name, joinCtx, dialect);

  // User filters
  for (const filter of filterLeaves(query.filters)) {
    if (isTenantScopedFilter(ds, filter, context)) {
      throw new Error(
        `Cannot filter on tenant field "${filter.field}" when runtime tenancy enforcement is active.`,
      );
    }
  }
  qb = applyFilterTree(qb, query.filters, filter => (
    queryTimeFilter(dialect, ds, filter, resolveFilterField(ds, filter.field, joinCtx, dialect), query.timezone)
  ));

  // Segments: author-defined, so they resolve dimensions directly rather
  // than through the caller-facing filter allow-list.
  for (const filter of segmentFilters(ds, query.segments)) {
    const predicates = queryTimeFilter(dialect, ds, filter, resolveDimensionExpression(ds, filter.field, joinCtx, dialect), query.timezone, { field: 'dimension' });
    for (const predicate of predicates) {
      qb = applyWherePredicate(qb, predicate);
    }
  }

  // Order, limit, offset
  qb = appendOrderLimitOffset(qb, query.orderBy, grain, query.limit, query.offset, joinCtx, dialect, { ds, dimensions: query.dimensions ?? [] });

  return qb;
}

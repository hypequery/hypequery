/** Metric validation, compilation orchestration and execution. */
import { queryReadsFinal, withFinalSafety } from './utils/dataset-source.js';
import { buildRelationshipBuilderContext } from './utils/relationship-builder-plan.js';
import { metricMeasureFilterFields } from './utils/measure-filter-relationships.js';
import { resolveDatasetSqlDialect } from './utils/dataset-sql-dialect.js';
import type { MetricRef, GrainedMetricRef, MetricQuery, MetricResult, ExecutionContext } from './types.js';
import type { QueryBuilderFactoryLike, QueryBuilderFactoryInput } from './query-builder-protocol.js';
import { toQueryBuilderFactory } from './query-builder-protocol.js';
import type { ValidationResult } from './validation.js';
import { assertMetricHandle, getMetricRef, getMetricGrain } from './utils/metric-handle.js';
import { validateMetricQueryInput } from './utils/metric-query-validation.js';
import { buildMetricQueryBuilder } from './utils/metric-query-builder.js';
import { buildDerivedMetricSql } from './utils/metric-derived-query.js';
import { overfetchLimit } from './utils/pagination.js';
import { toMetricQueryResult } from './utils/metric-query-result.js';
import { positionalBuilderStatement, renderStatement } from './utils/statement-parameters.js';
import { statementRunner, type StatementRunner } from './utils/statement-runner.js';

export interface MetricQueryEngineOptions {
  /** Query builder factory for executing metrics. */
  builderFactory: QueryBuilderFactoryInput;
}

export class MetricQueryEngine {
  private readonly builderFactory: QueryBuilderFactoryLike;

  constructor(options: MetricQueryEngineOptions) {
    this.builderFactory = toQueryBuilderFactory(options.builderFactory);
  }

  protected getBuilderFactory(): QueryBuilderFactoryLike {
    return this.builderFactory;
  }

  /** Resolve a per-call override against this engine's default factory. */
  protected resolveBuilderFactory(context?: ExecutionContext): QueryBuilderFactoryLike {
    const override = context?.runtime?.builderFactory;
    return override ? toQueryBuilderFactory(override) : this.getBuilderFactory();
  }

  /**
   * Execute a metric query. Generates SQL, applies tenant/filter context, executes.
   */
  async run<T = Record<string, unknown>>(
    metric: MetricRef | GrainedMetricRef,
    query: MetricQuery = {},
    context?: ExecutionContext,
  ): Promise<MetricResult<T>> {
    assertMetricHandle(metric);
    const validation = this.validate(metric, query, context);
    if (!validation.valid) {
      throw new Error(`Invalid metric query: ${validation.errors.join('; ')}`);
    }

    const start = Date.now();
    return this.runViaBuilder<T>(metric, query, context, start);
  }

  /**
   * Generate SQL without executing.
   */
  toSQL(
    metric: MetricRef | GrainedMetricRef,
    query: MetricQuery = {},
    context?: ExecutionContext,
  ): string {
    assertMetricHandle(metric);
    const validation = this.validate(metric, query, context);
    if (!validation.valid) {
      throw new Error(`Invalid metric query: ${validation.errors.join('; ')}`);
    }

    const ref = getMetricRef(metric);
    const grain = getMetricGrain(metric, query);
    const spec = ref.spec;

    if (spec.__type === 'derived_metric_spec') {
      return renderStatement(buildDerivedMetricSql(ref, spec, query, grain, this.resolveBuilderFactory(context), context)).sql;
    }

    const builder = buildMetricQueryBuilder(ref, spec, ref.dataset, query, grain, this.resolveBuilderFactory(context), context);
    return positionalBuilderStatement(builder).sql;
  }

  /**
   * Validate a metric query against the metric's contract.
   */
  validate(
    metric: MetricRef | GrainedMetricRef,
    query: MetricQuery,
    context?: ExecutionContext,
  ): ValidationResult {
    assertMetricHandle(metric);

    const queryValidation = validateMetricQueryInput(metric, query, context);
    if (!queryValidation.valid) {
      return queryValidation;
    }

    const ref = getMetricRef(metric);
    const grain = getMetricGrain(metric, query);

    try {
      if (ref.spec.__type === 'derived_metric_spec') {
        renderStatement(buildDerivedMetricSql(ref, ref.spec, query, grain, this.resolveBuilderFactory(context), context));
      } else {
        positionalBuilderStatement(buildMetricQueryBuilder(ref, ref.spec, ref.dataset, query, grain, this.resolveBuilderFactory(context), context));
      }
    } catch (error) {
      return {
        valid: false,
        errors: [error instanceof Error ? error.message : String(error)],
      };
    }

    return queryValidation;
  }

  // ---------------------------------------------------------------------------
  // Query builder path
  // ---------------------------------------------------------------------------

  private async runViaBuilder<T>(
    metric: MetricRef | GrainedMetricRef,
    query: MetricQuery,
    context: ExecutionContext | undefined,
    start: number,
  ): Promise<MetricResult<T>> {
    const prepared = this.prepareMetricStatement(metric, query, context, 'execution');
    const rows = await prepared.execute() as T[];
    return toMetricQueryResult(rows, {
      metric: getMetricRef(metric).name, query, sql: prepared.sql, timingMs: Date.now() - start, context,
    });
  }

  /**
   * Compile a validated metric query into something runnable. `execution`
   * over-fetches one row so the result can report `hasMore` without a count
   * query; `stream` runs the limit as is, since a stream reports no pagination.
   */
  protected prepareMetricStatement(
    metric: MetricRef | GrainedMetricRef,
    query: MetricQuery,
    context: ExecutionContext | undefined,
    mode: 'execution' | 'stream',
  ): StatementRunner & { sql: string } {
    const ref = getMetricRef(metric);
    const grain = getMetricGrain(metric, query);
    const spec = ref.spec;
    const activeBuilderFactory = this.resolveBuilderFactory(context);
    const abortSignal = context?.abortSignal;
    const buildQuery = mode === 'execution' ? { ...query, limit: overfetchLimit(query.limit) } : query;

    if (spec.__type === 'derived_metric_spec') {
      // Derived metrics: build CTE via builder, outer query via string, execute via rawQuery
      const planned = renderStatement(buildDerivedMetricSql(ref, spec, buildQuery, grain, activeBuilderFactory, context));
      // After planning, which validates the query; rawQuery drops builder settings.
      const readsFinal = queryReadsFinal(
        ref.dataset,
        buildRelationshipBuilderContext(
          ref.dataset, buildQuery, context, resolveDatasetSqlDialect(activeBuilderFactory), metricMeasureFilterFields(ref.dataset, spec),
        ),
      );
      const statement = withFinalSafety(readsFinal, planned);
      return {
        sql: statement.sql,
        ...statementRunner(activeBuilderFactory, { kind: 'raw', statement }, { abortSignal }),
      };
    }

    // Base metrics: fully use the builder, which carries its own settings.
    const builder = buildMetricQueryBuilder(ref, spec, ref.dataset, buildQuery, grain, activeBuilderFactory, context);
    return {
      sql: positionalBuilderStatement(builder).sql,
      ...statementRunner(activeBuilderFactory, { kind: 'builder', builder }, { abortSignal }),
    };
  }
}

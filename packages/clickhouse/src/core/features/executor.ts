import type { BuilderState, SchemaDefinition } from '../types/builder-state.js';
import { QueryBuilder } from '../query-builder.js';
import type { QueryLog } from '../utils/logger.js';
import { recordQuery } from '../utils/query-events.js';
import { substituteParameters } from '../utils.js';
import { splitSqlPlaceholders } from '../utils/sql-parens.js';
import type { DatabaseAdapter, QueryStatistics } from '../adapters/database-adapter.js';
import type { ClickHouseSettings } from '../../types/clickhouse-settings.js';
import type { CompiledStatement } from '../compiled/compiled-statement.js';
import { toCompiledStatement } from '../compiled/from-positional.js';

interface ExecutorRunOptions {
  queryId?: string;
  abortSignal?: AbortSignal;
  onStatistics?: (statistics: QueryStatistics) => void;
  logContext?: Partial<QueryLog>;
}

interface ExecutorStreamOptions {
  abortSignal?: AbortSignal;
}

export class ExecutorFeature<
  Schema extends SchemaDefinition<Schema>,
  State extends BuilderState<Schema, string, any, keyof Schema, Partial<Record<string, keyof Schema>>, any, any>
> {
  constructor(private builder: QueryBuilder<Schema, State>) { }

  toSQLWithParams(): { sql: string, parameters: any[] } {
    const compiled = this.compileQuery();
    return { sql: compiled.query, parameters: [...compiled.parameters] };
  }

  compile(): CompiledStatement {
    const { sql, parameters } = this.toSQLWithParams();
    return toCompiledStatement(sql, parameters, { settings: this.builder.toQueryNode().settings });
  }

  toSQLWithPlaceholders(placeholder: (value: unknown) => string): string {
    const { sql, parameters } = this.toSQLWithParams();
    const parts = splitSqlPlaceholders(sql);
    if (parts.length - 1 !== parameters.length) {
      throw new Error(`Mismatch between placeholders and parameters. Found ${parts.length - 1} placeholders but ${parameters.length} parameters.`);
    }
    let rendered = parts[0]!;
    for (let i = 0; i < parameters.length; i++) {
      rendered += placeholder(parameters[i]) + parts[i + 1]!;
    }
    return rendered;
  }

  toSQL(): string {
    const { sql, parameters } = this.toSQLWithParams();
    const adapter = this.builder.getAdapter();
    return adapter.render ? adapter.render(sql, parameters) : substituteParameters(sql, parameters);
  }

  async execute(options?: ExecutorRunOptions): Promise<State['output'][]> {
    const adapter = this.builder.getAdapter();
    const queryNode = this.builder.toQueryNode();
    const { onQuery } = this.builder.getRuntimeContext();
    const { sql, parameters } = this.toSQLWithParams();
    this.builder.getRuntimeContext().checkMissingFinal?.(queryNode);
    this.builder.getRuntimeContext().checkFullScan?.(queryNode);

    const startTime = Date.now();
    recordQuery({
      query: sql,
      parameters,
      startTime,
      status: 'started',
      queryId: options?.queryId,
      ...options?.logContext
    }, onQuery);

    try {
      const rows = await adapter.query<State['output']>(sql, parameters, {
        clickhouseSettings: queryNode.settings,
        queryId: options?.queryId,
        abortSignal: options?.abortSignal,
        ...(options?.onStatistics ? { onStatistics: options.onStatistics } : {}),
      });
      const endTime = Date.now();

      recordQuery({
        query: sql,
        parameters,
        startTime,
        endTime,
        duration: endTime - startTime,
        status: 'completed',
        rowCount: rows.length,
        queryId: options?.queryId,
        cacheRowCount: rows.length,
        ...options?.logContext
      }, onQuery);

      return rows;
    } catch (error) {
      const endTime = Date.now();
      recordQuery({
        query: sql,
        parameters,
        startTime,
        endTime,
        duration: endTime - startTime,
        status: 'error',
        error: error as Error,
        queryId: options?.queryId,
        ...options?.logContext
      }, onQuery);
      throw error;
    }
  }

  async stream(options?: ExecutorStreamOptions): Promise<ReadableStream<State['output'][]>> {
    return this.openStream((adapter, sql, parameters, clickhouseSettings) => {
      if (!adapter.stream) {
        throw new Error(`Streaming is not supported by adapter "${adapter.name}".`);
      }
      return adapter.stream<State['output']>(sql, parameters, {
        clickhouseSettings,
        abortSignal: options?.abortSignal,
      });
    });
  }

  async streamArrow(options?: ExecutorStreamOptions): Promise<ReadableStream<Uint8Array>> {
    return this.openStream((adapter, sql, parameters, clickhouseSettings) => {
      if (!adapter.streamArrow) {
        throw new Error(`Arrow streaming is not supported by adapter "${adapter.name}".`);
      }
      return adapter.streamArrow(sql, parameters, {
        clickhouseSettings,
        abortSignal: options?.abortSignal,
      });
    });
  }

  /** Opens a result stream with the builder's settings, logging the request. */
  private async openStream<R>(
    open: (
      adapter: DatabaseAdapter,
      sql: string,
      parameters: unknown[],
      clickhouseSettings: ClickHouseSettings | undefined,
    ) => Promise<R>,
  ): Promise<R> {
    const adapter = this.builder.getAdapter();
    const queryNode = this.builder.toQueryNode();
    const { onQuery } = this.builder.getRuntimeContext();
    const { sql, parameters } = this.toSQLWithParams();
    this.builder.getRuntimeContext().checkMissingFinal?.(queryNode);
    this.builder.getRuntimeContext().checkFullScan?.(queryNode);

    const startTime = Date.now();
    recordQuery({
      query: sql,
      parameters,
      startTime,
      status: 'started'
    }, onQuery);

    try {
      const stream = await open(adapter, sql, parameters, queryNode.settings);

      const endTime = Date.now();
      recordQuery({
        query: sql,
        parameters,
        startTime,
        endTime,
        duration: endTime - startTime,
        status: 'completed'
      }, onQuery);

      return stream;
    } catch (error) {
      const endTime = Date.now();
      recordQuery({
        query: sql,
        parameters,
        startTime,
        endTime,
        duration: endTime - startTime,
        status: 'error',
        error: error as Error
      }, onQuery);
      throw error;
    }
  }

  private compileQuery() {
    const queryNode = this.builder.toQueryNode();
    return this.builder.getDialect().compileQuery(queryNode, {
      tableName: this.builder.getTableName(),
    });
  }
}

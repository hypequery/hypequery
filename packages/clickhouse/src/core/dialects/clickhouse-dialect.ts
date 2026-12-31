import type { CompiledQuery, SelectQueryNode, SourceNode } from '../../types/index.js';
import { SQLFormatter } from '../formatters/sql-formatter.js';
import { formatIntervalLiteral } from '../utils/sql-literals.js';
import type { CompileQueryContext, SqlDialect } from './sql-dialect.js';

/** Appends without spreading: a spread of a very long `IN` list overflows the stack. */
function appendAll(target: unknown[], values: readonly unknown[]): void {
  for (const value of values) target.push(value);
}

export class ClickHouseDialect implements SqlDialect {
  readonly name = 'clickhouse';
  private formatter = new SQLFormatter();

  compileQuery(query: SelectQueryNode<any, any>, context: CompileQueryContext): CompiledQuery {
    const parts: string[] = [];
    const parameters: unknown[] = [];

    if (query.ctes?.length) {
      // CTE parameters lead the positional list because WITH renders first.
      const compiled = this.formatter.compileCtes(query);
      parts.push(`WITH ${query.recursiveCtes ? 'RECURSIVE ' : ''}${compiled.query}`);
      appendAll(parameters, compiled.parameters);
    }

    parts.push(`SELECT ${this.formatter.formatSelect(query)}`);
    const compiledSource = this.compileSource(
      query.from ?? { kind: 'table', name: context.tableName },
      context,
    );
    parts.push(`FROM ${compiledSource.query}`);
    appendAll(parameters, compiledSource.parameters);

    if (query.arrayJoins?.length) {
      parts.push(this.formatter.formatArrayJoins(query));
    }

    if (query.joins?.length) {
      const compiled = this.formatter.compileJoins(query);
      parts.push(compiled.query);
      appendAll(parameters, compiled.parameters);
    }

    if (query.prewhere) {
      const compiled = this.formatter.compileExpr(query.prewhere);
      parts.push(`PREWHERE ${compiled.query}`);
      appendAll(parameters, compiled.parameters);
    }

    if (query.where) {
      const compiled = this.formatter.compileExpr(query.where);
      parts.push(`WHERE ${compiled.query}`);
      appendAll(parameters, compiled.parameters);
    }

    if (query.groupBy?.length) {
      const groupByClause = `GROUP BY ${this.formatter.formatGroupBy(query)}`;
      parts.push(query.withTotals ? `${groupByClause} WITH TOTALS` : groupByClause);
    }

    if (query.having?.length) {
      const compiled = this.formatter.compileHaving(query);
      parts.push(`HAVING ${compiled.query}`);
      appendAll(parameters, compiled.parameters);
    }

    if (query.orderBy?.length) {
      parts.push(`ORDER BY ${this.formatter.formatOrderBy(query)}`);
    }

    if (query.limitBy) {
      parts.push(`LIMIT ${this.formatter.formatLimitBy(query)}`);
    }

    if (query.limit) {
      const offsetClause = query.offset ? `OFFSET ${query.offset}` : '';
      parts.push(`LIMIT ${query.limit} ${offsetClause}`);
    }

    return {
      query: parts.join(' ').trim(),
      parameters,
    };
  }

  formatTimeInterval(column: string, interval: string, method: string): string {
    if (method === 'toStartOfInterval') {
      return `${method}(${column}, INTERVAL ${formatIntervalLiteral(interval)})`;
    }

    return `${method}(${column})`;
  }

  formatSettings(settings: Record<string, unknown>): string {
    return Object.entries(settings)
      .map(([key, value]) => `${key}=${value}`)
      .join(', ');
  }

  private compileSource(source: SourceNode, context: CompileQueryContext): CompiledQuery {
    if (source.kind === 'table') {
      return {
        query: this.formatter.formatFrom(source),
        parameters: [],
      };
    }

    const compiled = this.compileQuery(source.query, context);
    return {
      query: `(${compiled.query})`,
      parameters: compiled.parameters,
    };
  }
}

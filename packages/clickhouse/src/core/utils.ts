import { dateToSqlExpression } from './utils/date-literal.js';
import { splitSqlPlaceholders } from './utils/sql-parens.js';

/**
 * Renders a value as a ClickHouse SQL literal.
 *
 * @deprecated Rendering values into SQL text is being retired. Adapters should
 * implement the compiled-statement capabilities (`queryCompiled`, …) and send
 * values as parameters; `toCompiledStatement()` converts a positional call.
 * Removed in 3.0.
 */
export function escapeValue(value: unknown): string {
  if (value === null) {
    return 'NULL';
  } else if (typeof value === 'boolean') {
    return value ? 'true' : 'false';
  } else if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      throw new Error('Cannot render a non-finite number as a SQL parameter');
    }
    return value.toString();
  } else if (typeof value === 'bigint') {
    return value.toString();
  } else if (typeof value === 'string') {
    const escaped = value.replace(/\\/g, '\\\\').replace(/'/g, "''");
    return `'${escaped}'`;
  } else if (value instanceof Date) {
    return dateToSqlExpression(value);
  } else {
    const serialized = JSON.stringify(value);
    if (serialized === undefined) {
      throw new Error(`Cannot render ${typeof value} as a SQL parameter`);
    }
    // JSON is still carried inside a ClickHouse string literal. Route it
    // through the same escaping as any other string so quotes in nested values
    // cannot terminate that literal.
    return escapeValue(serialized);
  }
}

/**
 * Renders positional `?` values into the SQL text.
 *
 * @deprecated Rendering values into SQL text is being retired. Adapters should
 * implement the compiled-statement capabilities (`queryCompiled`, …) and send
 * values as parameters; `toCompiledStatement()` converts a positional call
 * into `{name:Type}` placeholders plus values. Removed in 3.0.
 */
export function substituteParameters(sql: string, params: readonly unknown[]): string {
  const parts = splitSqlPlaceholders(sql);
  if (parts.length - 1 !== params.length) {
    throw new Error(`Mismatch between placeholders and parameters. Found ${parts.length - 1} placeholders but ${params.length} parameters.`);
  }

  let substitutedSql = '';
  for (let i = 0; i < params.length; i++) {
    substitutedSql += parts[i] + escapeValue(params[i]);
  }
  substitutedSql += parts[parts.length - 1];

  return substitutedSql;
} 

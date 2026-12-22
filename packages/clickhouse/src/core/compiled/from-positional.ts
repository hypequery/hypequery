import type { ClickHouseSettings } from '../../types/clickhouse-settings.js';
import { splitSqlPlaceholders } from '../utils/sql-parens.js';
import { inferParameter } from '../utils/parameter-inference.js';
import {
  COMPILED_STATEMENT_VERSION,
  type CompiledOperation,
  type CompiledParameter,
  type CompiledStatement,
} from './compiled-statement.js';

export interface ToCompiledStatementOptions {
  operation?: CompiledOperation;
  settings?: ClickHouseSettings;
}

/** Placeholder names hypequery generates. Distinct from names callers tend to pick. */
export function generatedParameterName(index: number): string {
  return `hq_p${index}`;
}

/**
 * Converts SQL with positional `?` placeholders and their values into a
 * {@link CompiledStatement} with typed `{hq_pN:Type}` placeholders.
 *
 * Each value's type is the one ClickHouse gives the literal hypequery would
 * otherwise render (see `inferParameter`), so the statement runs the same way
 * with its values bound server-side. `null` becomes `NULL` in the SQL, since it
 * is not a value a caller can use to change the statement. Question marks in
 * literals, quoted identifiers and comments are left alone.
 *
 * Third-party adapters can use this to support the compiled contract on top of
 * a positional caller, e.g. to bind values natively in an embedded engine.
 */
export function toCompiledStatement(
  sql: string,
  params: readonly unknown[] = [],
  options: ToCompiledStatementOptions = {},
): CompiledStatement {
  const parts = splitSqlPlaceholders(sql);
  if (parts.length - 1 !== params.length) {
    throw new Error(`Mismatch between placeholders and parameters. Found ${parts.length - 1} placeholders but ${params.length} parameters.`);
  }

  const parameters: CompiledParameter[] = [];
  let compiledSql = parts[0]!;
  for (let i = 0; i < params.length; i++) {
    const inferred = inferParameter(params[i]);
    if (inferred === null) {
      compiledSql += 'NULL';
    } else {
      const name = generatedParameterName(parameters.length);
      parameters.push({ name, type: inferred.type, value: inferred.value });
      compiledSql += `{${name}:${inferred.type}}`;
    }
    compiledSql += parts[i + 1]!;
  }

  return {
    version: COMPILED_STATEMENT_VERSION,
    operation: options.operation ?? 'query',
    sql: compiledSql,
    parameters,
    ...(options.settings && Object.keys(options.settings).length > 0 ? { settings: options.settings } : {}),
  };
}

import type { SqlExpression } from '../utils/sql-expressions.js';
import { inferParameter } from '../utils/parameter-inference.js';
import {
  COMPILED_STATEMENT_VERSION,
  type CompiledParameter,
  type CompiledStatement,
} from './compiled-statement.js';
import { generatedParameterName } from './from-positional.js';

const TYPED_PARAMETER = Symbol.for('hypequery.typedParameter');

/** A value with an explicit ClickHouse type, created by {@link param}. */
export interface TypedParameter<T = unknown> {
  readonly [TYPED_PARAMETER]: true;
  readonly type: string;
  readonly value: T;
}

/**
 * Binds a value as a server-side parameter of an explicit ClickHouse type, for
 * use inside a {@link compiled} template.
 *
 * Use it when the inferred type is not the one you want, and for compound
 * values: `param('Array(UInt64)', ids)`, `param('Map(String, UInt8)', flags)`.
 *
 * @example
 * ```ts
 * await db.query(compiled`SELECT * FROM events WHERE account_id = ${param('UInt64', accountId)}`);
 * ```
 */
export function param<T>(type: string, value: T): TypedParameter<T> {
  const trimmed = type.trim();
  if (!trimmed || /[{}]/.test(trimmed)) {
    throw new Error(`Invalid ClickHouse parameter type ${JSON.stringify(type)}.`);
  }
  return { [TYPED_PARAMETER]: true, type: trimmed, value };
}

export function isTypedParameter(value: unknown): value is TypedParameter {
  return typeof value === 'object' && value !== null && (value as Partial<TypedParameter>)[TYPED_PARAMETER] === true;
}

function isSqlExpression(value: unknown): value is SqlExpression {
  return typeof value === 'object'
    && value !== null
    && ((value as SqlExpression).__type === 'expression' || (value as SqlExpression).__type === 'aliased_expression')
    && typeof (value as SqlExpression).toSql === 'function';
}

/**
 * Builds a {@link CompiledStatement} from a template. Interpolated values never
 * enter the SQL text; each becomes a typed `{hq_pN:Type}` placeholder:
 *
 * - `param(type, value)` binds with that type;
 * - a plain value binds with the type ClickHouse gives the matching literal
 *   (`42` → `UInt8`, `'a'` → `String`, a `Date` → UTC `DateTime`);
 * - `null` is written as `NULL`;
 * - a trusted SQL expression from `raw()` / `selectExpr()` is inlined as SQL.
 *
 * Run it with `db.query()`, `db.stream()`, `db.streamArrow()` or `db.command()`.
 *
 * @example
 * ```ts
 * const rows = await db.query(compiled`
 *   SELECT id, created_at FROM events
 *   WHERE account_id = ${param('UInt64', accountId)} AND status = ${status}
 * `);
 * ```
 */
export function compiled(strings: TemplateStringsArray, ...values: unknown[]): CompiledStatement {
  const parameters: CompiledParameter[] = [];
  let sql = strings[0]!;

  values.forEach((value, index) => {
    if (value === undefined) {
      throw new Error(`compiled template value ${index + 1} is undefined. Pass null for SQL NULL.`);
    }
    if (isSqlExpression(value)) {
      sql += value.toSql();
    } else if (isTypedParameter(value)) {
      const name = generatedParameterName(parameters.length);
      parameters.push({ name, type: value.type, value: value.value });
      sql += `{${name}:${value.type}}`;
    } else {
      const inferred = inferParameter(value);
      if (inferred === null) {
        sql += 'NULL';
      } else {
        const name = generatedParameterName(parameters.length);
        parameters.push({ name, type: inferred.type, value: inferred.value });
        sql += `{${name}:${inferred.type}}`;
      }
    }
    sql += strings[index + 1]!;
  });

  return { version: COMPILED_STATEMENT_VERSION, operation: 'query', sql, parameters };
}

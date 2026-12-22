import type { ClickHouseSettings } from '../../types/clickhouse-settings.js';

/** Version of the {@link CompiledStatement} shape. Bumped only by a breaking change. */
export const COMPILED_STATEMENT_VERSION = 1 as const;

/**
 * What a statement does. `query` returns rows; `command` (DDL, `SYSTEM`,
 * `OPTIMIZE`, …) returns no rows.
 */
export type CompiledOperation = 'query' | 'command';

/** One server-side parameter: written in the SQL as `{name:type}`. */
export interface CompiledParameter {
  /** Placeholder name, matching `[A-Za-z_][A-Za-z0-9_]*`. */
  readonly name: string;
  /** ClickHouse type the server parses the value as, e.g. `UInt64` or `Array(String)`. */
  readonly type: string;
  /** The JavaScript value. Adapters send it as a query parameter, never as SQL text. */
  readonly value: unknown;
}

/**
 * A statement whose values travel separately from its SQL.
 *
 * `sql` contains ClickHouse `{name:Type}` placeholders and no caller values, so
 * it is safe to log. Adapters that implement the compiled capabilities send
 * `parameters` as ClickHouse query parameters (`query_params`); the server
 * substitutes them after parsing, so a value can never change the statement.
 */
export interface CompiledStatement {
  readonly version: typeof COMPILED_STATEMENT_VERSION;
  readonly operation: CompiledOperation;
  readonly sql: string;
  readonly parameters: readonly CompiledParameter[];
  /** Per-statement ClickHouse settings, e.g. from `.settings()` on a builder. */
  readonly settings?: ClickHouseSettings;
}

export function isCompiledStatement(value: unknown): value is CompiledStatement {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as Partial<CompiledStatement>;
  return candidate.version === COMPILED_STATEMENT_VERSION
    && (candidate.operation === 'query' || candidate.operation === 'command')
    && typeof candidate.sql === 'string'
    && Array.isArray(candidate.parameters);
}

/** The parameters as the name → value record ClickHouse clients take as `query_params`. */
export function compiledParameterValues(statement: CompiledStatement): Record<string, unknown> {
  const values: Record<string, unknown> = {};
  for (const parameter of statement.parameters) {
    values[parameter.name] = parameter.value;
  }
  return values;
}

import { bindNamedParameters } from '../utils/named-parameters.js';
import { compiledParameterValues, type CompiledStatement } from './compiled-statement.js';

/**
 * Rewrites a compiled statement for an adapter that only implements the
 * positional contract: each `{name:Type}` becomes `CAST(?, 'Type')` with its
 * value, which the adapter then renders. Used only as a fallback; the values
 * end up in the SQL text, as they always have on that path.
 */
export function toPositionalStatement(statement: CompiledStatement): { sql: string; parameters: unknown[] } {
  return bindNamedParameters(statement.sql, compiledParameterValues(statement), 'Compiled statement');
}

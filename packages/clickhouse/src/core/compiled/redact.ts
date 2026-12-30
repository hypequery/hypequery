import { replaceNamedPlaceholders } from '../utils/named-parameters.js';
import type { CompiledStatement } from './compiled-statement.js';

/**
 * A statement's SQL for logs and error reports: each bound value is replaced
 * by its type, as in `account_id = <UInt64>`. It is for reading, not for
 * running: with bound values it is not valid SQL, and without any it is the
 * statement itself. Values written into the SQL by hand, for example inside
 * `raw()`, are not bound, so they stay visible.
 */
export function redactStatement(statement: CompiledStatement): string {
  const bound = new Set(statement.parameters.map(parameter => parameter.name));
  return replaceNamedPlaceholders(statement.sql, (name, type) => (bound.has(name) ? `<${type}>` : undefined));
}

import type { ClickHouseSettings } from '../../types/clickhouse-settings.js';
import { splitSqlPlaceholders } from '../utils/sql-parens.js';
import { inferParameter } from '../utils/parameter-inference.js';
import { listChunks, MIN_ARRAY_LIST_LENGTH } from '../utils/list-parameters.js';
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

const LIST_START = /\bIN\s*\(\s*$/i;
const TUPLE_LIST_START = /\bIN\s*\(\s*\(\s*$/i;
const SEPARATOR = /^\s*,\s*$/;
const ROW_SEPARATOR = /^\s*\)\s*,\s*\(\s*$/;
const LIST_END = /^\s*\)/;
const TUPLE_LIST_END = /^\s*\)\s*\)/;

interface PlaceholderList {
  /** Number of placeholders in the list. */
  count: number;
  /** Columns per row: 1 for `IN (?, ?)`, more for `IN ((?, ?), (?, ?))`. */
  width: number;
}

/** The long `IN` list whose first placeholder follows `parts[start]`, if any. */
function longListAt(parts: readonly string[], start: number): PlaceholderList | undefined {
  const tuples = TUPLE_LIST_START.test(parts[start]!);
  if (!tuples && !LIST_START.test(parts[start]!)) return undefined;

  let end = start + 1;
  let width = tuples ? 0 : 1;
  let column = 1;
  for (; end < parts.length - 1; end++) {
    const between = parts[end]!;
    if (SEPARATOR.test(between)) {
      column += 1;
    } else if (tuples && ROW_SEPARATOR.test(between)) {
      if (width !== 0 && column !== width) return undefined;
      width = column;
      column = 1;
    } else {
      break;
    }
  }
  const count = end - start;
  if (count < MIN_ARRAY_LIST_LENGTH) return undefined;
  if (tuples && (width < 2 || column !== width)) return undefined;
  return (tuples ? TUPLE_LIST_END : LIST_END).test(parts[end]!) ? { count, width } : undefined;
}

/**
 * Converts SQL with positional `?` placeholders and their values into a
 * {@link CompiledStatement} with typed `{hq_pN:Type}` placeholders.
 *
 * Each value's type is the one ClickHouse gives the literal hypequery would
 * otherwise render (see `inferParameter`), so the statement runs the same way
 * with its values bound server-side. `null` becomes `NULL` in the SQL, since it
 * is not a value a caller can use to change the statement. A long `IN` list is
 * sent as `Array(...)` parameters, because ClickHouse limits the number of
 * parameters in a request. Question marks in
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
  const bind = (type: string, value: unknown): string => {
    const name = generatedParameterName(parameters.length);
    parameters.push({ name, type, value });
    return `{${name}:${type}}`;
  };
  let compiledSql = parts[0]!;
  for (let i = 0; i < params.length; i++) {
    const list = longListAt(parts, i);
    const chunks = list && listChunks(params.slice(i, i + list.count), list.width);
    if (list && chunks) {
      const arrays = chunks.map(chunk => 'cells' in chunk
        ? `[(${chunk.cells.map(cell => (cell === null ? 'NULL' : bind(cell.type, cell.value))).join(', ')})]`
        : bind(chunk.type, chunk.value));
      // The array replaces the parenthesised list: `IN (?, ?)` → `IN {p:Array(T)}`.
      const opened = list.width === 1 ? /\s*\(\s*$/ : /\s*\(\s*\(\s*$/;
      const closed = list.width === 1 ? LIST_END : TUPLE_LIST_END;
      compiledSql = compiledSql.replace(opened, ' ')
        + (arrays.length === 1 ? arrays[0]! : `arrayConcat(${arrays.join(', ')})`)
        + parts[i + list.count]!.replace(closed, '');
      i += list.count - 1;
      continue;
    }

    const inferred = inferParameter(params[i]);
    compiledSql += inferred === null ? 'NULL' : bind(inferred.type, inferred.value);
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

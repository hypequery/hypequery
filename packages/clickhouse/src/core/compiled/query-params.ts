import { escapeValue } from '../utils.js';
import { serializeCompoundParameter } from '../utils/compound-parameter.js';
import { replaceNamedPlaceholders } from '../utils/named-parameters.js';
import { parseParameterType } from '../utils/parameter-type.js';
import type { CompiledStatement } from './compiled-statement.js';

export interface ClickHouseStatementRequest {
  query: string;
  query_params?: Record<string, unknown>;
}

const TUPLE = /\bTuple\s*\(/;

function unwrapped(type: string): string {
  const { name, args } = parseParameterType(type);
  return (name === 'Nullable' || name === 'LowCardinality') && args.length === 1 ? unwrapped(args[0]!) : name;
}

/**
 * The statement as the ClickHouse JS client's `query` + `query_params`.
 *
 * Most values go to the client as they are: it formats arrays and maps itself.
 * It has no way to tell a tuple from an array, though, and writes
 * `[1,'a']` for `Tuple(UInt8, String)`. A parameter whose type contains a
 * tuple is therefore sent as its ClickHouse text in a `String` parameter and
 * cast to the declared type in SQL, the way the positional fallback binds it.
 * A top-level JSON object is sent as its JSON text.
 */
export function clickHouseStatementRequest(statement: CompiledStatement): ClickHouseStatementRequest {
  if (statement.parameters.length === 0) return { query: statement.sql };

  const query_params: Record<string, unknown> = {};
  const castFromText = new Map<string, string>();
  for (const { name, type, value } of statement.parameters) {
    const isObject = value !== null && typeof value === 'object' && !(value instanceof Date);
    if (isObject && unwrapped(type) === 'JSON') {
      query_params[name] = JSON.stringify(value);
    } else if (isObject && TUPLE.test(type)) {
      const text = serializeCompoundParameter(value, type) as string;
      if (parseParameterType(type).name === 'Map') {
        // ClickHouse cannot CAST a String to a Map; read a one-element array.
        castFromText.set(name, `CAST({${name}:String}, ${escapeValue(`Array(${type})`)})[1]`);
        query_params[name] = `[${text}]`;
      } else {
        castFromText.set(name, `CAST({${name}:String}, ${escapeValue(type)})`);
        query_params[name] = text;
      }
    } else {
      query_params[name] = value;
    }
  }

  const query = castFromText.size === 0
    ? statement.sql
    : replaceNamedPlaceholders(statement.sql, name => castFromText.get(name));
  return { query, query_params };
}

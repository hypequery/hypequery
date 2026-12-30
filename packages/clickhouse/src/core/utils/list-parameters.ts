import type { InferredParameter } from './parameter-inference.js';
import { inferParameter, integerTypeForRange } from './parameter-inference.js';

/**
 * Lists shorter than this keep one parameter per value. ClickHouse accepts at
 * most 1,000 HTTP form fields per request (`http_max_fields`), so longer ones
 * are sent as arrays.
 */
export const MIN_ARRAY_LIST_LENGTH = 100;

/**
 * Upper bound on one array parameter's URL-encoded text. ClickHouse rejects a
 * field over 128 KiB (`http_max_field_value_size`). An escaped character can
 * double the estimate, so this stays under half of that.
 */
const MAX_CHUNK_COST = 60_000;

/** One array-typed parameter holding part of a list. */
export interface ListChunk {
  type: string;
  value: unknown[];
}

/** A tuple too large for one HTTP field, bound as one parameter per column. */
export interface SplitRow {
  cells: InferredParameter[];
}

const utf8 = new TextEncoder();
const INTEGER = /^U?Int\d+$/;

/** The one type every value of a list position can be sent as, or `undefined`. */
function commonType(items: readonly InferredParameter[]): string | undefined {
  const types = new Set<string>();
  let nullable = false;
  for (const item of items) {
    if (item === null) nullable = true;
    else types.add(item.type);
  }
  if (types.size === 0) return undefined;

  const wrap = (type: string) => (nullable ? `Nullable(${type})` : type);
  if (types.size === 1) return wrap([...types][0]!);

  const names = [...types];
  if (names.every(name => INTEGER.test(name))) {
    let min: bigint | undefined;
    let max: bigint | undefined;
    for (const item of items) {
      if (item === null) continue;
      const value = BigInt(item.value as string | number);
      if (min === undefined || value < min) min = value;
      if (max === undefined || value > max) max = value;
    }
    const type = integerTypeForRange(min!, max!);
    return type && wrap(type);
  }
  if (names.every(name => name === 'Float64' || INTEGER.test(name))) {
    // An integer a double cannot hold would match different rows as Float64.
    const exact = items.every(item => item === null || item.type === 'Float64' || typeof item.value === 'number');
    return exact ? wrap('Float64') : undefined;
  }
  if (names.every(name => name.startsWith('DateTime'))) return wrap("DateTime64(3, 'UTC')");
  return undefined;
}

/** The JavaScript value the client formats as an array element of `type`. */
function elementValue(item: InferredParameter): unknown {
  if (item === null) return null;
  // Large integers are inferred as digits; inside an array the client would
  // quote them, which ClickHouse does not read as a number.
  return INTEGER.test(item.type) && typeof item.value === 'string' ? BigInt(item.value) : item.value;
}

function elementCost(item: InferredParameter): number {
  if (item === null) return 7;
  // At most three URL characters per byte, plus quotes and a separator.
  return utf8.encode(String(item.value)).length * 3 + 9;
}

function chunked<T>(items: readonly T[], cost: (item: T) => number): T[][] {
  const chunks: T[][] = [];
  let current: T[] = [];
  let total = 0;
  for (const item of items) {
    const itemCost = cost(item);
    if (current.length > 0 && total + itemCost > MAX_CHUNK_COST) {
      chunks.push(current);
      current = [];
      total = 0;
    }
    current.push(item);
    total += itemCost;
  }
  if (current.length > 0) chunks.push(current);
  return chunks;
}

/**
 * The values of an `IN` list as array parameters, split so each fits in one
 * HTTP field. `width` is the number of columns: above 1, `values` holds the
 * rows of a tuple list back to back, and a row too large for one field comes
 * back as a {@link SplitRow}.
 *
 * Returns `undefined` when the values have no common type that matches the same
 * rows as the individual literals would, so the caller binds them one by one.
 */
export function listChunks(values: readonly unknown[], width: number): Array<ListChunk | SplitRow> | undefined {
  const items = values.map(inferParameter);

  if (width === 1) {
    const type = commonType(items);
    if (!type) return undefined;
    return chunked(items, elementCost).map(chunk => ({ type: `Array(${type})`, value: chunk.map(elementValue) }));
  }

  const types: string[] = [];
  for (let column = 0; column < width; column++) {
    const type = commonType(items.filter((_, i) => i % width === column));
    if (!type) return undefined;
    types.push(type);
  }
  const rows: InferredParameter[][] = [];
  for (let i = 0; i < items.length; i += width) rows.push(items.slice(i, i + width));
  const type = `Array(Tuple(${types.join(', ')}))`;
  const rowCost = (row: InferredParameter[]) => row.reduce((sum, item) => sum + elementCost(item), 9);
  return chunked(rows, rowCost).map(chunk => {
    // An oversized row is always alone in its chunk.
    const row = chunk[0]!;
    if (rowCost(row) > MAX_CHUNK_COST) {
      return { cells: row.map((item, column) => item && { type: types[column]!, value: item.value }) };
    }
    return { type, value: chunk.map(cells => cells.map(elementValue)) };
  });
}

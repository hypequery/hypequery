/**
 * Key-order-free JSON, so equal values compare (and hash) equal however they
 * were built. Keys sort by UTF-16 code unit; object keys holding undefined are
 * dropped, as JSON.stringify drops them.
 */

/** `value` with every object's keys sorted, recursively; for hashing with JSON.stringify. */
export function sortKeysDeep(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeysDeep);
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value)
        .filter(([, item]) => item !== undefined)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([key, item]) => [key, sortKeysDeep(item)]),
    );
  return value;
}

/**
 * The canonical text of `value`, for comparing. Unlike JSON.stringify, an
 * undefined value (alone or in an array) reads "undefined", never null, so
 * a missing item never equals an explicit null.
 */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record)
      .filter((key) => record[key] !== undefined)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value) ?? "undefined";
}

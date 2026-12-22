/**
 * The identifier grammar hypequery accepts unquoted: an ASCII letter or `_`,
 * then letters, digits or `_`. Database, table, column, alias and parameter
 * names that match it are passed through as written; anything else must go
 * through {@link quoteIdentifier}. hypequery 3.0 will reject unquoted names
 * outside this grammar before running a query.
 */
export const PLAIN_IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** True when `name` is a single identifier that needs no quoting. */
export function isPlainIdentifier(name: string): boolean {
  return PLAIN_IDENTIFIER.test(name);
}

/** True when every dot-separated part of `path` (`db.table.column`) is a plain identifier. */
export function isPlainIdentifierPath(path: string): boolean {
  return path.length > 0 && path.split('.').every(isPlainIdentifier);
}

/**
 * Quotes one identifier for ClickHouse with backticks, escaping backslashes
 * and backticks, so any name (spaces, dots, keywords, unicode) is read as a
 * single identifier. Quote each part of a qualified name separately.
 *
 * @example
 * ```ts
 * db.table('events').select([raw(`${quoteIdentifier('user id')} AS user_id`)]);
 * ```
 */
export function quoteIdentifier(name: string): string {
  if (name.length === 0) {
    throw new Error('Cannot quote an empty identifier.');
  }
  if (name.includes('\0')) {
    throw new Error('Identifiers cannot contain NUL characters.');
  }
  return `\`${name.replace(/\\/g, '\\\\').replace(/`/g, '\\`')}\``;
}

const REFERENCES = /'(?:[^'\\]|\\.|'')*'|`((?:[^`\\]|\\.|``)+)`|"((?:[^"\\]|\\.|"")+)"|\b([A-Za-z_][A-Za-z0-9_]*)\b(?!\s*\()/g;

/**
 * Every name in a SQL expression that could be a column: identifiers and
 * quoted identifiers, but not string literals or function names. Qualifiers
 * and keywords are included, so the result is a superset of the columns read.
 */
export function referencedNames(sql: string): string[] {
  return [...sql.matchAll(REFERENCES)].flatMap(match => match[1] ?? match[2] ?? match[3] ?? []);
}

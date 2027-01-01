import type { DatasetSqlDialectRules } from '../dataset-sql-dialect.js';
import { isSafeSQLIdentifier } from '../sql-utils.js';

/**
 * Names ClickHouse doesn't read as a table alias in `name.column`: it parses a
 * literal, an operator or a set quantifier instead. Every other keyword works bare.
 */
const CLICKHOUSE_UNSAFE_ALIASES = new Set(['not', 'null', 'true', 'false', 'distinct', 'all', 'inf', 'nan']);

/**
 * The SQL spelling of a relationship's join alias, used both where the alias is
 * declared and in every `alias.column`. It follows the dialect's own column
 * spelling, so Postgres always quotes it (`order` is reserved there, and
 * unquoted case folds) and ClickHouse keeps it bare unless it would misparse.
 */
export function joinAlias(relationship: string, dialect: DatasetSqlDialectRules): string {
  return CLICKHOUSE_UNSAFE_ALIASES.has(relationship.toLowerCase()) || !isSafeSQLIdentifier(relationship)
    ? dialect.quoteIdentifier(relationship)
    : dialect.columnReference(relationship);
}

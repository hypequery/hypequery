/**
 * Table identity across databases (decision 0018). Inside the app a table is
 * `{database, name}`; its key, and the `source` a dataset emits, is the bare
 * name in the connection's default database and `database.name` otherwise.
 * Single-database connections therefore keep every key, SQL string and
 * fingerprint they had before.
 */

/** The only identifiers the app puts into SQL it writes itself. */
const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** A table as the assistant and APIs name it: `name`, or `database.name` outside the default. */
export const SOURCE_PATTERN = /^[A-Za-z_][A-Za-z0-9_]{0,127}(?:\.[A-Za-z_][A-Za-z0-9_]{0,127})?$/;

export type TableRef = {
  /** Absent: the connection's default database. */
  readonly database?: string;
  readonly name: string;
};

/** `source` (or a discovered table key) as a database and table; null if neither part is safe. */
export function parseSource(source: string): TableRef | null {
  const parts = source.split(".");
  if (parts.length === 1) return IDENTIFIER.test(parts[0]!) ? { name: parts[0]! } : null;
  if (parts.length === 2 && IDENTIFIER.test(parts[0]!) && IDENTIFIER.test(parts[1]!))
    return { database: parts[0]!, name: parts[1]! };
  return null;
}

/** The app will put this source into SQL: a safe name, optionally qualified by a safe database. */
export const isSafeSource = (source: string) => parseSource(source) !== null;

/** The table segment of a source: `hq_retail.orders` → `orders`. */
export const tableNameOf = (source: string) => source.slice(source.lastIndexOf(".") + 1);

/** The key, and emitted `source`, for a table: bare in the default database. */
export function sourceOf(database: string, name: string, defaultDatabase: string) {
  return database === defaultDatabase ? name : `${database}.${name}`;
}

/** The database a source reads: its qualifier, else the default. */
export function databaseOf(source: string, defaultDatabase: string) {
  const dot = source.indexOf(".");
  return dot < 0 ? defaultDatabase : source.slice(0, dot);
}

/**
 * `` `t` `` for a bare source and `` `db`.`t` `` for a qualified one; the bare
 * form is exactly what every builder emitted before multi-database support.
 */
export function quoteTable(
  source: string,
  unsafe: () => Error = () => new Error("Unsupported identifier"),
) {
  const ref = parseSource(source);
  if (!ref) throw unsafe();
  return ref.database ? `\`${ref.database}\`.\`${ref.name}\`` : `\`${ref.name}\``;
}

/**
 * Resolves a table named in ClickHouse metadata (a view's `TO` target or
 * source, a Distributed table's target) to an app key, when it is in one of
 * the allowed databases. Backticks are stripped; unqualified names are in
 * `context`, the database of the object that names them.
 */
export function resolveTableName(
  text: string | undefined,
  context: string,
  defaultDatabase: string,
  allowed: readonly string[],
): string | undefined {
  const parts = (text ?? "").replaceAll("`", "").split(".");
  const [database, name] =
    parts.length === 2 ? [parts[0]!, parts[1]!] : parts.length === 1 ? [context, parts[0]!] : [];
  if (!database || !name || !IDENTIFIER.test(name) || !allowed.includes(database)) return undefined;
  if (database !== defaultDatabase && !IDENTIFIER.test(database)) return undefined;
  return sourceOf(database, name, defaultDatabase);
}

/** The database a discovered table is in. */
export const tableDatabase = (
  schema: { readonly database: string },
  table: { readonly database?: string },
) => table.database ?? schema.database;

/** The databases a schema was discovered from, the default first. */
export const schemaDatabases = (schema: {
  readonly database: string;
  readonly databases?: readonly string[];
}): readonly string[] => (schema.databases?.length ? schema.databases : [schema.database]);

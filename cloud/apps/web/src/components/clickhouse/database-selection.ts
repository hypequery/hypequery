/** Client-side helpers for choosing a connection's databases (decision 0018). */

export type ListedDatabase = { name: string; tables: number };

/** The databases a connection reads: `database` is the default and is always in `databases`. */
export type DatabaseSelection = { database: string; databases: string[] };

export const MAX_SELECTED_DATABASES = 20;
const SYSTEM = new Set(["system", "INFORMATION_SCHEMA", "information_schema"]);

/** The default first, then the others once each, as the server stores them. */
export function normalizeSelection(selection: DatabaseSelection): DatabaseSelection {
  const databases = [...new Set(selection.databases.filter(Boolean))];
  const database = databases.includes(selection.database)
    ? selection.database
    : (databases[0] ?? "");
  return {
    database,
    databases: database ? [database, ...databases.filter((n) => n !== database)] : [],
  };
}

/** Checks or unchecks one database; the first one checked becomes the default. */
export function toggleDatabase(selection: DatabaseSelection, name: string): DatabaseSelection {
  const checked = selection.databases.includes(name);
  if (!checked && selection.databases.length >= MAX_SELECTED_DATABASES) return selection;
  return normalizeSelection({
    database: selection.database,
    databases: checked
      ? selection.databases.filter((item) => item !== name)
      : [...selection.databases, name],
  });
}

export function makeDefault(selection: DatabaseSelection, name: string): DatabaseSelection {
  return normalizeSelection({ database: name, databases: [...selection.databases, name] });
}

/** Why a typed database name can't be added, or null. */
export function addableDatabaseError(selection: DatabaseSelection, name: string): string | null {
  if (!name.trim()) return "Enter a database name.";
  if (name.trim().length > 128) return "Database names are at most 128 characters.";
  if (SYSTEM.has(name.trim())) return "ClickHouse system databases can't be used.";
  if (selection.databases.includes(name.trim())) return "Already chosen.";
  if (selection.databases.length >= MAX_SELECTED_DATABASES)
    return `Choose at most ${MAX_SELECTED_DATABASES} databases.`;
  return null;
}

/**
 * What a fresh test pre-selects: the user's server default when it has tables,
 * else the only database with tables, else nothing. Shown checked and marked
 * as the default, never applied out of sight.
 */
export function suggestedSelection(
  databases: readonly ListedDatabase[],
  currentDatabase: string | null | undefined,
): DatabaseSelection {
  const current = databases.find((item) => item.name === currentDatabase);
  const withTables = databases.filter((item) => item.tables > 0);
  const pick =
    current && current.tables > 0 ? current : withTables.length === 1 ? withTables[0] : null;
  return pick ? { database: pick.name, databases: [pick.name] } : { database: "", databases: [] };
}

/** "2 databases, 14 tables"; tables counted only for databases the test listed. */
export function selectionSummary(
  selection: DatabaseSelection,
  databases: readonly ListedDatabase[],
) {
  const count = selection.databases.length;
  const tables = selection.databases.reduce(
    (sum, name) => sum + (databases.find((item) => item.name === name)?.tables ?? 0),
    0,
  );
  return `${count} ${count === 1 ? "database" : "databases"}, ${tables.toLocaleString("en-US")} ${tables === 1 ? "table" : "tables"}`;
}

export const selectionKey = (selection: DatabaseSelection) =>
  JSON.stringify(normalizeSelection(selection));

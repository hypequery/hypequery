import { clickHouseSettingsForReadonlyLevel, DEFAULT_QUERY_LIMITS } from "./query-limits";
import type { ClickHouseAccessProfile } from "./access-profile";
import { MAX_CONNECTION_DATABASES, type ClickHouseTarget } from "./connection-input";
import { ClickHouseConnectionError, type ClickHouseQuery } from "./clickhouse-query";

/** ClickHouse's own databases: never offered for discovery or drafting. */
export const SYSTEM_DATABASES = ["system", "INFORMATION_SCHEMA", "information_schema"] as const;

export const isSystemDatabase = (name: string) =>
  (SYSTEM_DATABASES as readonly string[]).includes(name);

/** Databases listed by the connection test; more than this is not a picker. */
export const MAX_LISTED_DATABASES = 200;

export type ListedDatabase = { name: string; tables: number };

export type DatabaseListing = {
  /** Visible databases, by name, with their non-temporary table counts. */
  databases: ListedDatabase[];
  /** The server's default database for this user, when it is one of `databases`. */
  currentDatabase: string | null;
  /** More databases exist than were listed. */
  truncated: boolean;
};

const EXCLUDED = SYSTEM_DATABASES.map((name) => `'${name}'`).join(", ");

/**
 * Every database the user can see, with the tables it can see in each.
 * ClickHouse filters both system tables by the user's grants. Fixed text: no
 * customer value is put into it.
 */
export const LIST_DATABASES_SQL = `SELECT d.name AS name, toUInt32(ifNull(t.tables, 0)) AS tables, toUInt8(d.name = currentDatabase()) AS current
FROM system.databases AS d
LEFT JOIN (
  SELECT database, count() AS tables
  FROM system.tables
  WHERE NOT is_temporary AND database NOT IN (${EXCLUDED})
  GROUP BY database
) AS t ON t.database = d.name
WHERE d.name NOT IN (${EXCLUDED})
ORDER BY name
LIMIT ${MAX_LISTED_DATABASES + 1}
FORMAT JSONEachRow`;

/** Null when ClickHouse answered something other than the rows asked for. */
export function parseDatabaseListing(body: string): DatabaseListing | null {
  const databases: ListedDatabase[] = [];
  let currentDatabase: string | null = null;
  for (const line of body.split("\n")) {
    if (!line.trim()) continue;
    let row: unknown;
    try {
      row = JSON.parse(line);
    } catch {
      return null;
    }
    if (typeof row !== "object" || row === null) return null;
    const { name, tables, current } = row as Record<string, unknown>;
    const count = Number(tables);
    if (typeof name !== "string" || !name || !Number.isSafeInteger(count) || count < 0) return null;
    if (isSystemDatabase(name)) continue;
    databases.push({ name, tables: count });
    if (Number(current) === 1) currentDatabase = name;
  }
  const truncated = databases.length > MAX_LISTED_DATABASES;
  const listed = databases.slice(0, MAX_LISTED_DATABASES);
  return {
    databases: listed,
    currentDatabase:
      currentDatabase && listed.some((item) => item.name === currentDatabase)
        ? currentDatabase
        : null,
    truncated,
  };
}

/**
 * Lists the databases the connection's user can see, so the form can offer
 * them before a database is chosen. `input.database` may be empty.
 */
export async function listClickHouseDatabases<C extends ClickHouseTarget>(
  input: C,
  queryClickHouse: ClickHouseQuery<C>,
  profile?: ClickHouseAccessProfile,
): Promise<DatabaseListing> {
  const body = await queryClickHouse(input, LIST_DATABASES_SQL, {
    maxBytes: 64_000,
    timeoutMs: 8_000,
    deadlineMs: Date.now() + 8_000,
    ...(profile
      ? { settings: clickHouseSettingsForReadonlyLevel(profile.readonly, DEFAULT_QUERY_LIMITS) }
      : {}),
  });
  const listing = parseDatabaseListing(body);
  if (!listing)
    throw new ClickHouseConnectionError(
      "ClickHouse responded, but the database list was not in the expected format.",
      undefined,
      "query",
    );
  return listing;
}

/**
 * Why a saved selection is refused, or null. The default is always included
 * (`allowedDatabases` puts it first); ClickHouse's own databases never are.
 */
export function databaseSelectionError(selection: readonly string[]): string | null {
  if (!selection.length) return "Choose at least one database.";
  if (selection.length > MAX_CONNECTION_DATABASES)
    return `Choose at most ${MAX_CONNECTION_DATABASES} databases.`;
  const system = selection.find(isSystemDatabase);
  if (system) return `${system} is a ClickHouse system database and can't be used for datasets.`;
  return null;
}

import { appendFile, readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

import pg from "pg";

import { requireDirectDatabaseUrl } from "./database-endpoint.mjs";

const databaseUrl = process.env.DATABASE_URL?.trim();

if (!databaseUrl) {
  throw new Error("DATABASE_URL is required to validate database migrations.");
}

const expectedAuthTables = [
  "account",
  "invitation",
  "member",
  "mcp_o_auth_client",
  "mcp_oauth_grant",
  "oauth_access_token",
  "oauth_client_assertion",
  "oauth_client_resource",
  "oauth_consent",
  "oauth_refresh_token",
  "oauth_resource",
  "organization",
  "session",
  "user",
  "verification",
];
const journalPath = fileURLToPath(new URL("../drizzle/meta/_journal.json", import.meta.url));
const journal = JSON.parse(await readFile(journalPath, "utf8"));
const expectedMigrations = journal.entries.map((entry) => entry.tag);
// Neon's direct endpoint, never the pooler.
requireDirectDatabaseUrl(databaseUrl, "DATABASE_URL");

const pool = new pg.Pool({
  connectionString: databaseUrl,
  max: 1,
});

try {
  const [versionResult, migrationsResult, authTablesResult] = await Promise.all([
    pool.query("select current_setting('server_version') as version"),
    pool.query("select count(*)::integer as count from drizzle.__drizzle_migrations"),
    pool.query(
      `select tablename
       from pg_tables
       where schemaname = 'public'
         and tablename = any($1::text[])
       order by tablename`,
      [expectedAuthTables],
    ),
  ]);

  const postgresVersion = versionResult.rows[0].version;
  const appliedMigrationCount = migrationsResult.rows[0].count;
  const authTables = authTablesResult.rows.map((row) => row.tablename);
  const missingAuthTables = expectedAuthTables.filter((table) => !authTables.includes(table));

  if (appliedMigrationCount !== expectedMigrations.length) {
    throw new Error(
      `Expected ${expectedMigrations.length} applied migrations, found ${appliedMigrationCount}.`,
    );
  }

  if (missingAuthTables.length > 0) {
    throw new Error(`Missing Better Auth tables: ${missingAuthTables.join(", ")}.`);
  }

  const summary = [
    "## Migration validation",
    "",
    `- PostgreSQL: ${postgresVersion}`,
    `- Applied migrations: ${appliedMigrationCount}`,
    `- Better Auth tables: ${authTables.length}/${expectedAuthTables.length}`,
    "",
    "### Migration history",
    "",
    ...expectedMigrations.map((migration) => `- \`${migration}\``),
    "",
  ].join("\n");

  process.stdout.write(`${summary}\n`);

  if (process.env.GITHUB_STEP_SUMMARY) {
    await appendFile(process.env.GITHUB_STEP_SUMMARY, summary);
  }
} finally {
  await pool.end();
}

import { fileURLToPath } from "node:url";

import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import pg from "pg";

import { requireDirectDatabaseUrl } from "./database-endpoint.mjs";

const databaseUrl = process.env.DATABASE_URL?.trim();

if (!databaseUrl) {
  throw new Error("DATABASE_URL is required to run database migrations.");
}

// Neon's direct endpoint, never the pooler.
requireDirectDatabaseUrl(databaseUrl, "DATABASE_URL");

const pool = new pg.Pool({
  connectionString: databaseUrl,
  max: 1,
});

try {
  const db = drizzle(pool);
  const migrationsFolder = fileURLToPath(new URL("../drizzle", import.meta.url));

  await migrate(db, { migrationsFolder });
} finally {
  await pool.end();
}

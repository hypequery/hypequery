import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";

import { EXECUTOR_TABLES } from "@hypequery-app/execution-contract/executor-tables";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { openMigrationSession } from "@/lib/self-hosted/migration-session";
import { applyMigrations, underStartupLock } from "@/lib/self-hosted/migrations";

/**
 * A self-hosted instance migrates when web starts (decision 0034 §10), so two
 * replicas starting together both try. Against a real Postgres: an empty
 * database of its own, made here and dropped afterwards, beside the suite's.
 */
const suffix = randomBytes(6).toString("hex");
const database = `hq_migrate_race_${suffix}`;
const executorRole = `hq_race_executor_${suffix}`;
const folder = path.join(process.cwd(), "drizzle");

function scratchUrl(): string {
  const url = new URL(process.env.ISOLATION_DATABASE_URL!);
  url.pathname = `/${database}`;
  return url.toString();
}

async function admin<Result>(run: (client: Client) => Promise<Result>): Promise<Result> {
  const client = new Client({ connectionString: process.env.ISOLATION_DATABASE_URL });
  await client.connect();
  try {
    return await run(client);
  } finally {
    await client.end();
  }
}

describe("self-hosted start-up migrations", () => {
  beforeAll(async () => {
    await admin(async (client) => {
      await client.query(`CREATE DATABASE ${database}`);
      await client.query(`CREATE ROLE ${executorRole} NOLOGIN`);
    });
  }, 60_000);

  afterAll(async () => {
    await admin(async (client) => {
      await client.query(`DROP DATABASE IF EXISTS ${database} WITH (FORCE)`);
      await client.query(`DROP ROLE IF EXISTS ${executorRole}`);
    });
  }, 60_000);

  it("applies each migration once when two replicas start together, then grants the executor its tables", async () => {
    const start = async () => {
      const session = await openMigrationSession(scratchUrl(), { attempts: 1, folder });
      try {
        await underStartupLock(session, () => applyMigrations(session, { executorRole }));
      } finally {
        await session.close();
      }
    };
    await expect(Promise.all([start(), start()])).resolves.toEqual([undefined, undefined]);

    const journal = JSON.parse(readFileSync(path.join(folder, "meta/_journal.json"), "utf8")) as {
      entries: unknown[];
    };
    const client = new Client({ connectionString: scratchUrl() });
    await client.connect();
    try {
      const applied = await client.query(
        "SELECT count(*)::int AS applied, count(DISTINCT hash)::int AS distinct_hashes FROM drizzle.__drizzle_migrations",
      );
      expect(applied.rows[0]).toEqual({
        applied: journal.entries.length,
        distinct_hashes: journal.entries.length,
      });

      const grants = await client.query(
        "SELECT table_name, privilege_type FROM information_schema.role_table_grants WHERE grantee = $1 ORDER BY table_name",
        [executorRole],
      );
      expect(grants.rows.map((row) => row.table_name)).toEqual([...EXECUTOR_TABLES].sort());
      expect(new Set(grants.rows.map((row) => row.privilege_type))).toEqual(new Set(["SELECT"]));
    } finally {
      await client.end();
    }

    // A third start, with nothing left to do, changes nothing.
    await start();
  }, 120_000);
});

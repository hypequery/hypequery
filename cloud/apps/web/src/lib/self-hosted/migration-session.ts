import path from "node:path";

import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Client } from "pg";

import type { MigrationSession } from "./migrations";

/**
 * The migrations folder beside the server: `apps/web/drizzle`, which is the
 * working directory of `next start` and of the standalone server in the image.
 */
export function migrationsFolder(workingDirectory: string = process.cwd()): string {
  return path.join(workingDirectory, "drizzle");
}

async function connect(databaseUrl: string, attempts: number, waitMs: number): Promise<Client> {
  for (let attempt = 1; ; attempt += 1) {
    const client = new Client({ connectionString: databaseUrl });
    try {
      await client.connect();
      return client;
    } catch (error) {
      await client.end().catch(() => undefined);
      if (attempt >= attempts) throw error;
      await new Promise((resolve) => setTimeout(resolve, waitMs));
    }
  }
}

/**
 * One connection to Postgres, retried while the database starts: a service
 * that starts beside its database often starts first.
 */
export async function openMigrationSession(
  databaseUrl: string,
  options: { readonly attempts?: number; readonly waitMs?: number; readonly folder?: string } = {},
): Promise<MigrationSession> {
  const client = await connect(databaseUrl, options.attempts ?? 30, options.waitMs ?? 2_000);
  const folder = options.folder ?? migrationsFolder();
  return {
    async query(sql, parameters) {
      const result = await client.query(sql, parameters ? [...parameters] : undefined);
      return result.rows as Record<string, unknown>[];
    },
    migrate: () => migrate(drizzle(client), { migrationsFolder: folder }),
    close: () => client.end(),
  };
}

import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { db, databaseDriver } from "@/db";

type Database = typeof db;

/**
 * Runs writes atomically on either driver: a transaction on node-postgres, and
 * Neon's transactional batch on neon-http, which has no interactive
 * transactions. `build` is called with the executor the writes must use and
 * returns them in order: the change first, then whatever must commit with it
 * (its audit events). Resolves to the change's result.
 */
export async function atomically<T>(
  build: (executor: Database) => readonly [PromiseLike<T>, ...PromiseLike<unknown>[]],
): Promise<T> {
  if (databaseDriver === "node-postgres") {
    const postgres = db as unknown as NodePgDatabase;
    return postgres.transaction(async (transaction) => {
      const [change, ...rest] = build(transaction as unknown as Database);
      const result = await change;
      for (const write of rest) await write;
      return result;
    });
  }
  const writes = build(db) as unknown as Parameters<Database["batch"]>[0];
  const results = (await db.batch(writes)) as readonly unknown[];
  return results[0] as T;
}

import { neon } from "@neondatabase/serverless";
import { drizzle as neonDrizzle } from "drizzle-orm/neon-http";
import { drizzle as postgresDrizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";

import { serverEnvironment } from "@/lib/config/server-environment";

import { databaseDriverFor } from "./database-driver";
import { postgresPoolConfig, survivePoolErrors } from "./postgres-pool";
import * as schema from "./schema";

const databaseURL = serverEnvironment().databaseURL;
export const databaseDriver = databaseDriverFor(databaseURL);

function createNeonDatabase() {
  return neonDrizzle(neon(databaseURL), { schema });
}

type Database = ReturnType<typeof createNeonDatabase>;

function createDatabase(): Database {
  if (databaseDriver === "neon-http") return createNeonDatabase();

  // The Neon HTTP driver cannot talk to any other PostgreSQL server: a local
  // one, or a self-hosted instance's.
  const pool = new Pool(postgresPoolConfig(databaseURL));
  survivePoolErrors(pool);
  return postgresDrizzle(pool, { schema }) as unknown as Database;
}

export const db = createDatabase();

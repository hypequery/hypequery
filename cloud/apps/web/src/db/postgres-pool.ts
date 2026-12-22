import type { Pool, PoolConfig } from "pg";

type Environment = Readonly<Record<string, string | undefined>>;

export const DEFAULT_DATABASE_POOL_MAX = 20;

/**
 * node-postgres waits forever for a free connection by default, so a
 * saturated pool or an unreachable Postgres would hang every request instead
 * of failing it. Ten seconds is longer than any healthy checkout.
 */
export const DATABASE_CONNECTION_TIMEOUT_MS = 10_000;

/**
 * Settings for the web tier's pool on a self-hosted or local Postgres.
 * `DATABASE_POOL_MAX` is per web process; Postgres allows 100 connections by
 * default and the executor holds up to ten of its own.
 */
export function postgresPoolConfig(
  databaseURL: string,
  environment: Environment = process.env,
): PoolConfig {
  const raw = environment.DATABASE_POOL_MAX?.trim();
  const max = raw ? Number(raw) : DEFAULT_DATABASE_POOL_MAX;
  if (!Number.isSafeInteger(max) || max < 1 || max > 1_000) {
    throw new Error("DATABASE_POOL_MAX must be a whole number from 1 to 1000.");
  }
  return {
    connectionString: databaseURL,
    application_name: "hypequery-web",
    max,
    connectionTimeoutMillis: DATABASE_CONNECTION_TIMEOUT_MS,
  };
}

/**
 * Keeps web up when an idle connection drops (Postgres restarting during an
 * upgrade, a network reset). pg reports that on the pool; with no listener
 * Node treats it as an unhandled `error` event. The pool has already
 * discarded the client and opens a new one on the next query.
 */
export function survivePoolErrors(
  pool: Pick<Pool, "on">,
  warn: (message: string, details: Record<string, unknown>) => void = console.warn,
) {
  pool.on("error", (error: Error & { code?: string }) => {
    warn("Database connection dropped while idle.", {
      event: "web_database_idle_error",
      code: error.code ?? null,
      message: error.message,
    });
  });
}

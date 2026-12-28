/**
 * Migrations at start-up, for a self-hosted instance (decision 0034 §10).
 *
 * The web service applies the migrations in `drizzle/` before it serves
 * anything, holding a Postgres advisory lock so two replicas starting
 * together apply them once. `HYPEQUERY_AUTO_MIGRATION_DISABLED=true` hands
 * them to the operator.
 *
 * It then gives the executor's own role read access to the tables it reads,
 * when `HYPEQUERY_EXECUTOR_DATABASE_ROLE` names that role (decision 0008: the
 * executor never connects as the web service). The operator, or the bundled
 * Postgres, creates the role; this only grants.
 *
 * Our hosted deployment migrates from CI with its own role and runs none of
 * this.
 */

import { EXECUTOR_TABLES } from "@hypequery-app/execution-contract/executor-tables";

type Environment = Readonly<Record<string, string | undefined>>;

export const AUTO_MIGRATION_DISABLED = "HYPEQUERY_AUTO_MIGRATION_DISABLED";
export const EXECUTOR_DATABASE_ROLE = "HYPEQUERY_EXECUTOR_DATABASE_ROLE";

/** One lock for every hypequery instance on a database. */
const STARTUP_LOCK = "hashtext('hypequery:startup-migrations')";

const ROLE_NAME = /^[a-z_][a-z0-9_]{0,62}$/;

export function migrationSettingProblems(environment: Environment): string[] {
  const problems: string[] = [];
  const disabled = environment[AUTO_MIGRATION_DISABLED]?.trim();
  if (disabled && disabled !== "true" && disabled !== "false") {
    problems.push(`${AUTO_MIGRATION_DISABLED} must be "true" or "false".`);
  }
  const role = environment[EXECUTOR_DATABASE_ROLE]?.trim();
  if (role && !ROLE_NAME.test(role)) {
    problems.push(
      `${EXECUTOR_DATABASE_ROLE} must be a plain Postgres role name (lowercase letters, digits and underscores).`,
    );
  }
  return problems;
}

export function migratesAtStartup(environment: Environment): boolean {
  return environment[AUTO_MIGRATION_DISABLED]?.trim() !== "true";
}

export function executorDatabaseRole(environment: Environment): string | null {
  return environment[EXECUTOR_DATABASE_ROLE]?.trim() || null;
}

/** Exactly what decision 0008 allows the executor: `SELECT` on the tables it reads. */
export function executorGrantStatements(role: string): string[] {
  if (!ROLE_NAME.test(role)) throw new Error(`${EXECUTOR_DATABASE_ROLE} is not a role name.`);
  const tables = EXECUTOR_TABLES.map((table) => `"${table}"`).join(", ");
  return [`GRANT USAGE ON SCHEMA public TO "${role}"`, `GRANT SELECT ON ${tables} TO "${role}"`];
}

/** One database session: the lock is held by it, so everything runs on it. */
export interface MigrationSession {
  query(sql: string, parameters?: readonly unknown[]): Promise<readonly Record<string, unknown>[]>;
  /** Applies every pending migration. */
  migrate(): Promise<void>;
  close(): Promise<void>;
}

export class ExecutorRoleMissingError extends Error {
  constructor(role: string) {
    super(
      `${EXECUTOR_DATABASE_ROLE} names "${role}", which is not a role in this database. Create it first (CREATE ROLE "${role}" LOGIN PASSWORD '…'), then start again.`,
    );
    this.name = "ExecutorRoleMissingError";
  }
}

/**
 * Runs `work` while holding the start-up advisory lock, so replicas starting
 * together take turns. A second caller waits for the first.
 */
export async function underStartupLock(
  session: MigrationSession,
  work: () => Promise<void>,
): Promise<void> {
  await session.query(`SELECT pg_advisory_lock(${STARTUP_LOCK})`);
  try {
    await work();
  } finally {
    // Closing the session frees the lock too, so a failure here must not hide
    // the one that stopped the work.
    await session.query(`SELECT pg_advisory_unlock(${STARTUP_LOCK})`).catch(() => undefined);
  }
}

/**
 * Applies pending migrations and the executor's grants. Call it under the
 * start-up lock; a second caller then finds nothing left to do.
 */
export async function applyMigrations(
  session: MigrationSession,
  options: { readonly executorRole: string | null },
): Promise<void> {
  await session.migrate();
  if (!options.executorRole) return;
  const found = await session.query("SELECT 1 FROM pg_roles WHERE rolname = $1", [
    options.executorRole,
  ]);
  if (found.length === 0) throw new ExecutorRoleMissingError(options.executorRole);
  for (const statement of executorGrantStatements(options.executorRole)) {
    await session.query(statement);
  }
}

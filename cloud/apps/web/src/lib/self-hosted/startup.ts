/**
 * What a self-hosted instance does before it serves anything (decision 0034
 * §10): check its configuration, bring the database up to date, then create
 * what `HYPEQUERY_INIT_*` asks for.
 *
 * Our hosted deployment runs none of it: its configuration is reported by
 * `/api/readyz` and its migrations run from CI.
 */

import { parseServerEnvironment } from "@/lib/config/server-environment";
import { isHostedCloud } from "@/lib/entitlements/instance";

import { parseInitConfig, type InitConfig } from "./init-config";
import {
  applyMigrations,
  executorDatabaseRole,
  migratesAtStartup,
  migrationSettingProblems,
  type MigrationSession,
  underStartupLock,
} from "./migrations";
import { telemetrySettingProblems } from "./telemetry";
import { updateCheckSettingProblems } from "./update-check";

type Environment = Readonly<Record<string, string | undefined>>;

/** A production server of a self-hosted instance, not `next build` collecting page data. */
export function runsSelfHostedStartup(environment: Environment): boolean {
  return (
    !isHostedCloud(environment) &&
    environment.NODE_ENV === "production" &&
    environment.NEXT_PHASE !== "phase-production-build"
  );
}

export class StartupError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "StartupError";
  }
}

export interface StartupDependencies {
  readonly openSession: (databaseUrl: string) => Promise<MigrationSession>;
  /** Headless init (`HYPEQUERY_INIT_*`), run once the database is up to date. */
  readonly initialize: (config: InitConfig) => Promise<void>;
  readonly log: (line: string) => void;
}

/**
 * Throws a `StartupError` whose message is for the operator: every
 * configuration problem at once, or why the database could not be prepared.
 */
export async function startSelfHostedInstance(
  environment: Environment,
  dependencies: StartupDependencies,
): Promise<void> {
  if (!runsSelfHostedStartup(environment)) return;

  const settingProblems = [
    ...migrationSettingProblems(environment),
    ...telemetrySettingProblems(environment),
    ...updateCheckSettingProblems(environment),
  ];
  const init = parseInitConfig(environment, settingProblems);
  let databaseUrl: string;
  try {
    databaseUrl = parseServerEnvironment(environment).databaseURL;
  } catch (error) {
    const extra = settingProblems.map((problem) => `\n- ${problem}`).join("");
    throw new StartupError(`${(error as Error).message}${extra}`);
  }
  if (settingProblems.length) {
    throw new StartupError(
      `Invalid server environment:\n${settingProblems.map((problem) => `- ${problem}`).join("\n")}`,
    );
  }

  const migrates = migratesAtStartup(environment);
  if (!migrates) {
    dependencies.log("Migrations are not applied at start-up (HYPEQUERY_AUTO_MIGRATION_DISABLED).");
    if (!init) return;
  }
  const session = await openSession(databaseUrl, dependencies);
  try {
    await underStartupLock(session, async () => {
      if (migrates) await migrate(environment, session, dependencies);
      // Init looks for what exists before creating it, so two replicas doing it
      // at once could both find nothing.
      if (init) await initialize(init, dependencies);
    });
  } catch (error) {
    if (error instanceof StartupError) throw error;
    throw new StartupError(`Could not take the start-up lock: ${(error as Error).message}`);
  } finally {
    await session.close().catch(() => undefined);
  }
}

async function openSession(
  databaseUrl: string,
  dependencies: StartupDependencies,
): Promise<MigrationSession> {
  try {
    return await dependencies.openSession(databaseUrl);
  } catch (error) {
    throw new StartupError(
      `Could not connect to Postgres (DATABASE_URL): ${(error as Error).message}. A password with special characters must be percent-encoded in the URL.`,
    );
  }
}

async function migrate(
  environment: Environment,
  session: MigrationSession,
  dependencies: StartupDependencies,
): Promise<void> {
  try {
    await applyMigrations(session, { executorRole: executorDatabaseRole(environment) });
    dependencies.log("Database migrations are up to date.");
  } catch (error) {
    throw new StartupError(`Database migration failed: ${(error as Error).message}`);
  }
}

async function initialize(config: InitConfig, dependencies: StartupDependencies): Promise<void> {
  try {
    await dependencies.initialize(config);
  } catch (error) {
    throw new StartupError(`Init (HYPEQUERY_INIT_*) failed: ${(error as Error).message}`);
  }
}

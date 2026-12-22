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
  executorDatabaseRole,
  migrateUnderLock,
  migratesAtStartup,
  migrationSettingProblems,
  type MigrationSession,
} from "./migrations";
import { telemetrySettingProblems } from "./telemetry";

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

  if (migratesAtStartup(environment)) {
    await migrate(environment, databaseUrl, dependencies);
  } else {
    dependencies.log("Migrations are not applied at start-up (HYPEQUERY_AUTO_MIGRATION_DISABLED).");
  }

  if (init) {
    try {
      await dependencies.initialize(init);
    } catch (error) {
      throw new StartupError(`Init (HYPEQUERY_INIT_*) failed: ${(error as Error).message}`);
    }
  }
}

async function migrate(
  environment: Environment,
  databaseUrl: string,
  dependencies: StartupDependencies,
): Promise<void> {
  let session: MigrationSession;
  try {
    session = await dependencies.openSession(databaseUrl);
  } catch (error) {
    throw new StartupError(
      `Could not connect to Postgres (DATABASE_URL): ${(error as Error).message}. A password with special characters must be percent-encoded in the URL.`,
    );
  }
  try {
    await migrateUnderLock(session, { executorRole: executorDatabaseRole(environment) });
    dependencies.log("Database migrations are up to date.");
  } catch (error) {
    throw new StartupError(`Database migration failed: ${(error as Error).message}`);
  } finally {
    await session.close().catch(() => undefined);
  }
}

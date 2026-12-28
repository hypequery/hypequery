import { organizationCreatorsNotice } from "@/ee/organization-creators/creators";
import { licenseNotice } from "@/lib/entitlements/license";

import { openMigrationSession } from "./migration-session";
import { runsSelfHostedStartup, startSelfHostedInstance } from "./startup";
import { telemetryNotice, telemetrySettings } from "./telemetry";
import { updateCheckNotice } from "./update-check";

/**
 * Runs a self-hosted instance's start-up from `instrumentation.ts` and stops
 * the process with the reason when it fails: a server that can't reach its
 * database, or was given a wrong setting, must not start serving. Then starts
 * the scheduler, which runs for as long as the server does.
 */
export async function bootSelfHostedInstance(): Promise<void> {
  const log = (line: string) => console.info(`[hypequery] ${line}`);
  try {
    await startSelfHostedInstance(process.env, {
      openSession: openMigrationSession,
      // Loaded only when asked for: it pulls in the whole of sign-in.
      initialize: async (config) => {
        const [{ initializeInstance }, { initStore }] = await Promise.all([
          import("./init"),
          import("./init-store"),
        ]);
        await initializeInstance(config, initStore, { log });
      },
      log,
    });
  } catch (error) {
    console.error(`[hypequery] ${(error as Error).message}`);
    process.exit(1);
  }
  if (!runsSelfHostedStartup(process.env)) return;

  const license = licenseNotice(process.env);
  if (license) log(license);
  log(telemetryNotice(telemetrySettings(process.env)));
  log(updateCheckNotice(process.env));
  // Loaded here, not at the top: they open the database pool.
  const [{ startScheduler }, { selfHostedJobs }, { jobLeaseStore }, { serverEnvironment }] =
    await Promise.all([
      import("./scheduler"),
      import("./jobs"),
      import("./scheduler-store"),
      import("@/lib/config/server-environment"),
    ]);
  const { organizationCreators, signIn, databaseURL } = serverEnvironment();
  if (organizationCreators) {
    log(organizationCreatorsNotice(organizationCreators, { mail: signIn.mail !== null }));
  }
  startScheduler(selfHostedJobs(process.env, databaseURL), jobLeaseStore, {
    log,
  });
}

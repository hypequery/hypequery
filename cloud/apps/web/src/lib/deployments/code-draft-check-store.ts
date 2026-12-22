import type {
  ProtocolDeploymentContractAnyVersion,
  ProtocolDeploymentReleaseTarget,
} from "@hypequery/protocol";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { codeDraftChecks } from "@/db/schema";
import { getStoredClickHouseConnection } from "@/lib/clickhouse/connection-store";
import { verifyGrainChecks } from "@hypequery/onboard-engine/grain-check-runner";
import { discoverSchema } from "@hypequery/onboard-engine/introspection";
import { verifyMeasures } from "@hypequery/onboard-engine/measure-checks";
import {
  runCodeDraftChecks,
  unavailableCodeDraftChecks,
  type CodeDraftCheckAccess,
  type CodeDraftCheckReport,
} from "./code-draft-checks";
import { queryClickHouse } from "@/lib/clickhouse/test-connection";

/** The stored checks for one code draft release, or null when they haven't run. */
export async function readCodeDraftChecks(
  releaseIdentity: string,
): Promise<CodeDraftCheckReport | null> {
  const rows = await db
    .select({ report: codeDraftChecks.report })
    .from(codeDraftChecks)
    .where(eq(codeDraftChecks.releaseIdentity, releaseIdentity))
    .limit(1);
  return rows[0]?.report ?? null;
}

/** Customer data is read only by server code, under each check's own read and time caps. */
function clickHouseAccess(
  credentials: NonNullable<Awaited<ReturnType<typeof getStoredClickHouseConnection>>>,
): CodeDraftCheckAccess {
  return {
    discover: () => discoverSchema(credentials, queryClickHouse),
    grain: (schema, tables) => verifyGrainChecks(credentials, queryClickHouse, schema, tables),
    measures: (schema, contract) => verifyMeasures(credentials, queryClickHouse, schema, contract),
  };
}

/**
 * Runs the app's number checks on a code draft release and stores the result,
 * or returns the stored one. Takes up to about 45 seconds (discovery, grain
 * and measure checks, each under its own deadline).
 */
export async function ensureCodeDraftChecks(input: {
  target: ProtocolDeploymentReleaseTarget;
  projectId: string;
  releaseIdentity: string;
  contract: ProtocolDeploymentContractAnyVersion;
  /** Run again even when a result is stored (the member asked to check again). */
  rerun?: boolean;
}): Promise<CodeDraftCheckReport> {
  if (!input.rerun) {
    const stored = await readCodeDraftChecks(input.releaseIdentity);
    // A run that couldn't check anything is kept for the review to show, never reused.
    if (stored && stored.status !== "unavailable") return stored;
  }
  const credentials = await getStoredClickHouseConnection(input.target);
  const report = credentials
    ? await runCodeDraftChecks(input.contract, input.releaseIdentity, clickHouseAccess(credentials))
    : unavailableCodeDraftChecks(
        input.releaseIdentity,
        "This project has no ClickHouse connection, so the number checks didn't run.",
      );
  await db
    .insert(codeDraftChecks)
    .values({
      releaseIdentity: input.releaseIdentity,
      projectId: input.projectId,
      report,
      checkedAt: new Date(report.checkedAt),
    })
    .onConflictDoUpdate({
      target: codeDraftChecks.releaseIdentity,
      set: { report, checkedAt: new Date(report.checkedAt) },
    });
  return report;
}

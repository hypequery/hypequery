import { createHash } from "node:crypto";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { onboardingQueryHistorySettings } from "@/db/schema";
import type { ClickHouseConnectionSummary } from "./connection-store";
import type { HistoryConsent } from "@hypequery/onboard-engine/query-history";

export function historyConnectionFingerprint(connection: ClickHouseConnectionSummary) {
  return createHash("sha256")
    .update(
      JSON.stringify([
        connection.host,
        connection.database,
        connection.username,
        connection.verifiedAt.toISOString(),
      ]),
    )
    .digest("hex");
}
export async function readHistoryConsent(
  projectId: string,
  connection: ClickHouseConnectionSummary | null,
): Promise<HistoryConsent> {
  const [row] = await db
    .select()
    .from(onboardingQueryHistorySettings)
    .where(eq(onboardingQueryHistorySettings.projectId, projectId))
    .limit(1);
  const fingerprint = connection ? historyConnectionFingerprint(connection) : "";
  return {
    // On by default (decision 0014, 2026-10-26): only privacy-filtered shapes are kept, and
    // the connection's own grant on system.query_log decides whether anything can be read.
    // An explicit "off" in Settings holds across connection changes.
    enabled: Boolean(connection && (!row || row.enabled)),
    revision: row?.revision ?? 0,
    connectionFingerprint: fingerprint,
    serviceAccounts: row?.serviceAccounts ?? [],
  };
}

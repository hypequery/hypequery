import { sql } from "drizzle-orm";
import { db } from "@/db";
import type { ClickHouseConnectionSummary } from "@/lib/clickhouse/connection-store";
import {
  historyConnectionFingerprint,
  readHistoryConsent,
} from "@/lib/clickhouse/query-history-store";
import {
  historySchemaFingerprint,
  type QueryHistoryReport,
} from "@hypequery/onboard-engine/query-history";
import type { SemanticDraft } from "@/lib/semantic-draft/draft/draft-record";
import {
  SemanticDraftConflictError,
  ledgerInsert,
  writable,
} from "@/lib/semantic-draft/draft/store";
import { draftLedgerEntries } from "@/lib/semantic-draft/ledger/ledger-records";
import { toPlainJson } from "@/lib/plain-json";

const sourceGuard = (projectId: string, connection: ClickHouseConnectionSummary | null) =>
  connection
    ? sql`EXISTS (SELECT 1 FROM clickhouse_connection c WHERE c.project_id = ${projectId}
      AND c.host = ${connection.host} AND c.database = ${connection.database} AND c.username = ${connection.username}
      AND c.verified_at = ${connection.verifiedAt} FOR SHARE)`
    : sql`NOT EXISTS (SELECT 1 FROM clickhouse_connection c WHERE c.project_id = ${projectId})`;

/** Policy replacement and erasure commit together; a stale consent update cannot erase newer evidence. */
export async function saveHistoryConsent(
  projectId: string,
  userId: string,
  connection: ClickHouseConnectionSummary | null,
  expectedRevision: number,
  enabled: boolean,
  serviceAccounts: string[],
) {
  if (enabled && !connection) throw new SemanticDraftConflictError();
  const fingerprint = connection ? historyConnectionFingerprint(connection) : "";
  const changed = await db.execute(sql`
    WITH setting AS (
      INSERT INTO onboarding_query_history_setting (project_id, enabled, revision, connection_fingerprint, service_accounts_json, updated_by_user_id)
      SELECT ${projectId}, ${enabled}, 1, ${fingerprint}, ${JSON.stringify(serviceAccounts)}::jsonb, ${userId}
      WHERE ${expectedRevision} = 0 AND ${sourceGuard(projectId, connection)}
      ON CONFLICT (project_id) DO NOTHING
      RETURNING project_id
    ), replacement AS (
      UPDATE onboarding_query_history_setting SET enabled = ${enabled}, revision = revision + 1,
        connection_fingerprint = ${fingerprint}, service_accounts_json = ${JSON.stringify(serviceAccounts)}::jsonb,
        updated_by_user_id = ${userId}, updated_at = now()
      WHERE project_id = ${projectId} AND revision = ${expectedRevision} AND ${expectedRevision} > 0
        AND ${sourceGuard(projectId, connection)} RETURNING project_id
    ), changed AS (SELECT project_id FROM setting UNION ALL SELECT project_id FROM replacement), cleared AS (
      UPDATE semantic_draft SET schema_json = schema_json - 'queryHistory', revision = revision + 1, updated_at = now()
      WHERE project_id IN (SELECT project_id FROM changed) AND schema_json ? 'queryHistory'
    ) SELECT project_id FROM changed`);
  if (!changed.rows.length) throw new SemanticDraftConflictError();
  return {
    enabled,
    revision: expectedRevision + 1,
    connectionFingerprint: fingerprint,
    serviceAccounts,
  };
}

/** Exact source, policy, schema and working-copy CAS: disabling during a read discards its result. */
export async function saveQueryHistory(
  draft: SemanticDraft,
  report: QueryHistoryReport,
  connection: ClickHouseConnectionSummary,
  userId: string,
) {
  if (
    report.schemaFingerprint !== historySchemaFingerprint(draft.schema) ||
    report.connectionFingerprint !== historyConnectionFingerprint(connection)
  )
    throw new SemanticDraftConflictError();
  const schema = { ...draft.schema, queryHistory: report };
  const entries = draftLedgerEntries(schema, draft.contract, draft.onboardingResolutions ?? []);
  const result = await db.execute(sql`
    WITH consent AS (
      SELECT project_id FROM onboarding_query_history_setting
      WHERE project_id = ${draft.projectId} AND enabled AND revision = ${report.consentRevision}
        AND connection_fingerprint = ${report.connectionFingerprint} FOR UPDATE
    ), working AS (
      UPDATE semantic_draft SET schema_json = ${JSON.stringify(schema)}::jsonb, revision = revision + 1,
        updated_by_user_id = ${userId}, updated_at = now(),
        onboarding_entry_ids_json = ${JSON.stringify(entries.map((entry) => entry.id))}::jsonb
      WHERE ${writable(draft.projectId, draft.deploymentDraftId, draft.revision)}
        AND project_id IN (SELECT project_id FROM consent)
        AND contract_json = ${JSON.stringify(toPlainJson(draft.storedContract ?? draft.contract))}::jsonb
        AND schema_json = ${JSON.stringify(draft.schema)}::jsonb AND ${sourceGuard(draft.projectId, connection)}
      RETURNING project_id, deployment_draft_id
    ), ledger AS (${ledgerInsert(entries)}) SELECT project_id FROM working`);
  if (!result.rows.length) throw new SemanticDraftConflictError();
}

/** Re-check current consent and connection for each provider turn; persisted reports alone grant no permission. */
export async function authorizedHistoryContext(organizationId: string, draft: SemanticDraft) {
  const { getClickHouseConnection } = await import("@/lib/clickhouse/connection-store");
  const { queryHistoryContext } = await import("@hypequery/onboard-engine/query-history");
  const connection = await getClickHouseConnection(organizationId, draft.projectId);
  const consent = await readHistoryConsent(draft.projectId, connection);
  const report = draft.schema.queryHistory;
  if (
    !consent.enabled ||
    !report ||
    report.consentRevision !== consent.revision ||
    report.connectionFingerprint !== consent.connectionFingerprint
  )
    return undefined;
  return queryHistoryContext(report, draft.schema) ?? undefined;
}

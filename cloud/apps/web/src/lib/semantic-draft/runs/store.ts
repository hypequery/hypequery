import { randomUUID } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { onboardingRuns } from "@/db/schema";
import type { ClickHouseConnectionSummary } from "@/lib/clickhouse/connection-store";
import { historyConnectionFingerprint } from "@/lib/clickhouse/query-history-store";
import type { DiscoveredSchema } from "@hypequery/onboard-engine/introspection";
import { draftLedgerEntries } from "@/lib/semantic-draft/ledger/ledger-records";
import { toPlainJson } from "@/lib/plain-json";
import { ledgerInsert, writable } from "@/lib/semantic-draft/draft/draft-record";
import { SemanticDraftConflictError, type SemanticDraft } from "@/lib/semantic-draft/draft/store";
import { reconcileRun, runCells, settledCells, type RunState } from "./state";
const where = (projectId: string, draftId: string) =>
  and(eq(onboardingRuns.projectId, projectId), eq(onboardingRuns.draftId, draftId));
export async function readRun(projectId: string, draftId: string) {
  return (await db.select().from(onboardingRuns).where(where(projectId, draftId)).limit(1))[0]
    ?.state;
}
export class RunConflictError extends Error {}
/** The actor still may run checks over this exact connection; the rows stay locked until commit. */
const authority = (
  draft: SemanticDraft,
  actorId: string,
  connection: ClickHouseConnectionSummary,
) => sql`
 EXISTS (SELECT 1 FROM project p
 JOIN member m ON m.organization_id=p.organization_id AND m.user_id=${actorId}
 JOIN clickhouse_connection c ON c.project_id=p.id
 WHERE p.id=${draft.projectId}
 AND m.role IN ('owner','admin','member') AND c.host=${connection.host} AND c.database=${connection.database}
 AND c.username=${connection.username} AND c.verified_at=${connection.verifiedAt} FOR SHARE OF m,c,p)`;
/** The exact working copy the run read, and it is still writable (live, not code-managed). */
const snapshot = (draft: SemanticDraft) => sql`${writable(
  draft.projectId,
  draft.deploymentDraftId,
  draft.revision,
)}
 AND setup_answers_json IS NOT DISTINCT FROM ${draft.setupAnswers ? JSON.stringify(draft.setupAnswers) : null}::jsonb
 AND contract_json=${JSON.stringify(toPlainJson(draft.storedContract ?? draft.contract))}::jsonb
 AND schema_json=${JSON.stringify(draft.schema)}::jsonb`;
const policy = (projectId: string, revision: number) =>
  revision === 0
    ? sql`NOT EXISTS (SELECT 1 FROM onboarding_query_history_setting WHERE project_id=${projectId})`
    : sql`EXISTS (SELECT 1 FROM onboarding_query_history_setting WHERE project_id=${projectId}
      AND revision=${revision} FOR SHARE)`;
export async function prepareRun(
  draft: SemanticDraft,
  actorId: string,
  connection: ClickHouseConnectionSummary,
  consentRevision: number,
  mode: "start" | "resume" = "resume",
  expectedRunId?: string,
) {
  const previous = await readRun(draft.projectId, draft.deploymentDraftId);
  if (expectedRunId !== undefined && previous?.id !== expectedRunId)
    throw new SemanticDraftConflictError();
  if (previous?.retryAfter && Date.parse(previous.retryAfter) > Date.now())
    throw new RunConflictError("This check is waiting before a retry. Resume shortly.");
  let state: RunState;
  try {
    if (
      mode === "start" &&
      previous?.status === "running" &&
      previous.leaseUntil &&
      Date.parse(previous.leaseUntil) > Date.now()
    )
      throw new RunConflictError(
        "This run is still working. Wait for its checkpoint before starting again.",
      );
    state = reconcileRun(
      mode === "start" ? undefined : previous,
      runCells(draft, historyConnectionFingerprint(connection), consentRevision),
      {
        id: randomUUID(),
        actorId,
        connection: historyConnectionFingerprint(connection),
        consentRevision,
        revision: draft.revision,
        now: new Date().toISOString(),
        schema: draft.schema,
      },
    );
  } catch (error) {
    throw new RunConflictError(
      error instanceof Error ? error.message : "Could not prepare this run.",
    );
  }
  // One statement works with both PostgreSQL and the production Neon HTTP driver.
  // Lock the exact working copy, then CAS the previous run so concurrent starts have one winner.
  const result = await db.execute(sql`
    WITH working AS (SELECT project_id FROM semantic_draft WHERE ${snapshot(draft)}
      AND ${authority(draft, actorId, connection)} AND ${policy(draft.projectId, consentRevision)} FOR UPDATE)
    INSERT INTO onboarding_run(project_id,draft_id,state_json)
    SELECT project_id,${draft.deploymentDraftId},${JSON.stringify(state)}::jsonb FROM working
    ON CONFLICT(project_id,draft_id) DO UPDATE SET state_json=EXCLUDED.state_json
      WHERE onboarding_run.state_json=${JSON.stringify(previous ?? null)}::jsonb
    RETURNING project_id`);
  if (!result.rows.length) throw new SemanticDraftConflictError();
  return state;
}
export async function changeRun(
  projectId: string,
  draftId: string,
  previous: RunState,
  next: RunState,
) {
  const result = await db
    .update(onboardingRuns)
    .set({ state: next })
    .where(
      and(
        where(projectId, draftId),
        sql`${onboardingRuns.state}=${JSON.stringify(previous)}::jsonb`,
      ),
    )
    .returning({ draftId: onboardingRuns.draftId });
  return Boolean(result.length);
}
export async function cancelRun(projectId: string, draftId: string, runId: string) {
  const current = await readRun(projectId, draftId);
  if (!current || current.id !== runId) throw new SemanticDraftConflictError();
  if (current.status === "cancelled" || current.status === "completed") return current;
  const state: RunState = {
    ...current,
    status: "cancelled",
    // The cell a worker was on has no result: it runs again on resume.
    cells: settledCells(current.cells),
    lease: undefined,
    leaseUntil: undefined,
    reason: "Cancelled by a member. Finished checkpoints are retained for resume.",
    updatedAt: new Date().toISOString(),
  };
  if (!(await changeRun(projectId, draftId, current, state)))
    throw new SemanticDraftConflictError();
  return state;
}
/** Proof, ledger and finished cell commit together; a cancelled/stolen lease cannot save any of them. */
export async function commitRunCell(
  draft: SemanticDraft,
  connection: ClickHouseConnectionSummary,
  previous: RunState,
  next: RunState,
  schema: DiscoveredSchema,
) {
  const entries = draftLedgerEntries(schema, draft.contract, draft.onboardingResolutions ?? []);
  const result = await db.execute(sql`
    WITH eligible AS (
      SELECT project_id FROM semantic_draft WHERE ${snapshot(draft)}
      AND ${authority(draft, previous.actorId, connection)} AND ${policy(draft.projectId, previous.consentRevision)} FOR UPDATE
    ), run AS (
      UPDATE onboarding_run SET state_json=${JSON.stringify(next)}::jsonb
      WHERE project_id=${draft.projectId} AND draft_id=${draft.deploymentDraftId}
       AND state_json=${JSON.stringify(previous)}::jsonb AND state_json->>'status'='running'
       AND (state_json->>'leaseUntil')::timestamptz>now()
       AND EXISTS(SELECT 1 FROM eligible) RETURNING project_id
    ), working AS (
      UPDATE semantic_draft SET schema_json=${JSON.stringify(schema)}::jsonb,
       onboarding_entry_ids_json=${JSON.stringify(entries.map((entry) => entry.id))}::jsonb,
       revision=revision+1,updated_at=now(),updated_by_user_id=${previous.actorId}
      WHERE ${snapshot(draft)} AND EXISTS(SELECT 1 FROM run) RETURNING project_id,deployment_draft_id
    ), ledger AS (${ledgerInsert(entries)}) SELECT project_id FROM working`);
  if (!result.rows.length) throw new SemanticDraftConflictError();
}

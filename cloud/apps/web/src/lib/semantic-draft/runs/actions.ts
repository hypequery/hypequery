import { after } from "next/server";
import { getClickHouseConnection } from "@/lib/clickhouse/connection-store";
import { readHistoryConsent } from "@/lib/clickhouse/query-history-store";
import { SemanticDraftConflictError } from "@/lib/semantic-draft/draft/draft-errors";
import type { SemanticDraft } from "@/lib/semantic-draft/draft/draft-record";
import { cancelRun, prepareRun, readRun } from "./store";
import { runBackgroundBatch } from "./worker";

export type RunAction = "start" | "resume" | "cancel";

/** The project has no saved ClickHouse connection to run checks against. */
export class RunConnectionMissingError extends Error {}
/** Resume or cancel named a run that is not the draft's current one. */
export class RunNotCurrentError extends SemanticDraftConflictError {}

/**
 * Starts, resumes or cancels a draft's onboarding run, and schedules its first
 * bounded batch after the response. The caller has checked the draft is live
 * and, except to cancel, that the member read its current revision. Shared by
 * the setup route and the `drafts.run` operation.
 */
export async function actOnRun(
  draft: SemanticDraft,
  actor: { userId: string; organizationId: string },
  action: RunAction,
  runId?: string,
) {
  if (action === "cancel") {
    if (!runId) throw new RunNotCurrentError();
    return cancelRun(draft.projectId, draft.deploymentDraftId, runId);
  }
  const connection = await getClickHouseConnection(actor.organizationId, draft.projectId);
  if (!connection) throw new RunConnectionMissingError();
  const [current, consent] = await Promise.all([
    readRun(draft.projectId, draft.deploymentDraftId),
    readHistoryConsent(draft.projectId, connection),
  ]);
  if (action === "resume" && (!current || current.id !== runId)) throw new RunNotCurrentError();
  const run = await prepareRun(draft, actor.userId, connection, consent.revision, action, runId);
  if (run.status === "queued")
    after(() => runBackgroundBatch(draft.projectId, draft.deploymentDraftId, run.id));
  return run;
}

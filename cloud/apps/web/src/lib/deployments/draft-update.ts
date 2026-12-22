import { prepareDraftContract } from "@/lib/contracts";
import { sql } from "drizzle-orm";
import { db } from "@/db";
import { readPublishedDeploymentContract } from "@/lib/control-plane/active-contract";
import { staticGates } from "@/lib/semantic-draft/checks/gates";
import { mergeDraftContracts, type DraftMergeChoice } from "@/lib/semantic-draft/review/merge";
import {
  readDraft,
  readManagedBy,
  SemanticDraftConflictError,
  SemanticDraftReadOnlyError,
  writable,
} from "@/lib/semantic-draft/draft/store";
import { withEndpointPaths } from "@hypequery/onboard-engine/endpoint-paths";
import { EMPTY_CONTRACT } from "@/lib/semantic-draft/contract/draft-contract";
import type { loadDraftResource } from "./draft-resource";

/** A draft resource and who acts on it: a dashboard session or a registry operation. */
type AuthorizedDraft = NonNullable<Awaited<ReturnType<typeof loadDraftResource>>> & {
  readonly userId: string;
};
export class DraftUpdateInputError extends Error {
  /** `conflict`: the user must choose a side; otherwise the draft isn't ready to update. */
  constructor(
    message: string,
    readonly kind: "conflict" | "not-ready" = "not-ready",
  ) {
    super(message);
  }
}

/** Snapshot only; explicit selection never hydrates, edits or moves staging. */
export async function readDraftUpdate(
  auth: AuthorizedDraft,
  resolutions: Readonly<Record<string, DraftMergeChoice>> = {},
) {
  if (auth.named.source !== "chat" || (await readManagedBy(auth.target.project.id)) === "code")
    throw new SemanticDraftReadOnlyError();
  const baseRevision = auth.named.baseRevision;
  const publishedRevision = auth.target.project.currentRevision;
  if (baseRevision === publishedRevision)
    throw new DraftUpdateInputError(
      "This draft is already based on the current Production version.",
    );
  const [working, base, published] = await Promise.all([
    readDraft(auth.target.project.id, auth.draftId),
    baseRevision ? readPublishedDeploymentContract(auth.target.target, baseRevision) : undefined,
    publishedRevision
      ? readPublishedDeploymentContract(auth.target.target, publishedRevision)
      : undefined,
  ]);
  if (!working)
    throw new DraftUpdateInputError("Open this draft in Data Model before updating it.");
  if (working.archived)
    throw new DraftUpdateInputError("This draft is archived and cannot be updated.");
  if ((baseRevision && !base) || (publishedRevision && !published))
    throw new SemanticDraftConflictError();
  let contract;
  try {
    contract = prepareDraftContract(working.contract);
  } catch {
    throw new DraftUpdateInputError("Fix the draft's contract errors before updating it.");
  }
  const original = base?.deployment ?? EMPTY_CONTRACT;
  const current = published?.deployment ?? EMPTY_CONTRACT;
  const preview = mergeDraftContracts(original, contract, current);
  const ids = new Set(preview.conflicts.map((conflict) => conflict.id));
  if (Object.keys(resolutions).some((id) => !ids.has(id)))
    throw new DraftUpdateInputError(
      "A conflict choice no longer matches this update. Reload it.",
      "conflict",
    );
  const merged = Object.keys(resolutions).length
    ? mergeDraftContracts(original, contract, current, resolutions)
    : preview;
  const gates = staticGates(merged.contract, working.schema);
  return {
    working,
    update: {
      draftId: auth.draftId,
      name: auth.named.name,
      workingRevision: working.revision,
      baseRevision,
      publishedRevision,
      latestReleaseIdentity: auth.named.latestReleaseIdentity,
      ...merged,
      gates,
      canApply: merged.resolved && gates.slice(0, 2).every((gate) => gate.ok),
    },
  };
}
export type DraftUpdate = Awaited<ReturnType<typeof readDraftUpdate>>["update"];

/** Lock project → draft → working row, matching publish/save ordering. */
export async function applyDraftUpdate(auth: AuthorizedDraft, update: DraftUpdate) {
  if (!update.canApply)
    throw new DraftUpdateInputError(
      "Resolve all conflicts and validation errors first.",
      "conflict",
    );
  const contract = withEndpointPaths(prepareDraftContract(update.contract));
  const result = await db.execute(sql`
    WITH locked_project AS MATERIALIZED (
      SELECT id, current_revision, managed_by FROM project
      WHERE id = ${auth.target.project.id} FOR UPDATE
    ), named AS MATERIALIZED (
      SELECT d.id, d.base_revision, d.latest_release_identity, d.source
      FROM deployment_draft d JOIN locked_project e ON d.project_id = e.id
      WHERE d.id = ${auth.draftId} FOR UPDATE OF d
    ), working AS (
      UPDATE semantic_draft SET contract_json = ${JSON.stringify(contract)}::jsonb,
        revision = semantic_draft.revision + 1, updated_by_user_id = ${auth.userId}, updated_at = now()
      FROM locked_project e, named d
      WHERE ${writable(auth.target.project.id, auth.draftId, update.workingRevision)}
        AND semantic_draft.deployment_draft_id = d.id AND semantic_draft.project_id = e.id
        AND d.source = 'chat'
        AND d.base_revision IS NOT DISTINCT FROM ${update.baseRevision}::text
        AND d.latest_release_identity IS NOT DISTINCT FROM ${update.latestReleaseIdentity}::text
        AND e.current_revision IS NOT DISTINCT FROM ${update.publishedRevision}::text
        AND e.managed_by = 'chat'
      RETURNING semantic_draft.revision
    ), updated AS (
      UPDATE deployment_draft d SET base_revision = ${update.publishedRevision},
        latest_release_identity = NULL, updated_at = now()
      WHERE d.id = ${auth.draftId} AND EXISTS (SELECT 1 FROM working)
      RETURNING d.id
    )
    SELECT working.revision FROM working, updated
  `);
  if (result.rows.length !== 1) throw new SemanticDraftConflictError();
  // Keep immutable old releases, but invalidate staging so an old saved model
  // cannot promote under the new base. Save & test must produce a fresh pointer.
  return { contract, revision: update.workingRevision + 1 };
}

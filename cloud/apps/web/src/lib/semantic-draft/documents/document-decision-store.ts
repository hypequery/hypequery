import { and, eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { onboardingDocumentProposals } from "@/db/schema";
import type { SemanticDraft } from "@/lib/semantic-draft/draft/draft-record";
import { SemanticDraftConflictError, writable } from "@/lib/semantic-draft/draft/store";
import type { OnboardingEntry } from "../ledger/ledger";
import { scopedDefinitions, type DocumentProposal } from "./document-decisions";

export async function readDocumentProposals(
  projectId: string,
  draftId: string,
): Promise<DocumentProposal[]> {
  const rows = await db
    .select({ proposal: onboardingDocumentProposals.proposal })
    .from(onboardingDocumentProposals)
    .where(
      and(
        eq(onboardingDocumentProposals.projectId, projectId),
        eq(onboardingDocumentProposals.draftId, draftId),
      ),
    );
  return rows.map((row) => row.proposal).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}
export function currentDocumentEntries(proposals: readonly DocumentProposal[]) {
  const latest = new Map<string, OnboardingEntry>();
  for (const entry of proposals
    .flatMap((proposal) =>
      proposal.status === "applied" && proposal.entry ? [proposal.entry] : [],
    )
    .sort((a, b) => a.recordedAt.localeCompare(b.recordedAt) || a.id.localeCompare(b.id)))
    latest.set(entry.logicalKey, entry);
  return [...latest.values()];
}

/** Proposal status, accepted immutable entry, invalidation and working revision commit atomically. */
export async function writeDocumentProposal(
  draft: SemanticDraft,
  proposal: DocumentProposal,
  previous?: DocumentProposal,
  userId = proposal.createdBy,
): Promise<void> {
  const apply = previous?.status === "proposed" && proposal.status === "applied";
  const review = previous?.status === "applied" && proposal.reviewedAt !== previous.reviewedAt;
  const bump = apply || review;
  const affected = new Set(
    scopedDefinitions(draft.contract, proposal.edit.scope).map((definition) => definition.name),
  );
  const schema =
    apply && proposal.edit.change === "override"
      ? {
          ...draft.schema,
          measureChecks: draft.schema.measureChecks?.filter(
            (check) => !affected.has(`${check.dataset}.${check.measure}`),
          ),
        }
      : draft.schema;
  const entry = bump ? proposal.entry : undefined;
  const result = await db.execute(sql`
    WITH locked AS MATERIALIZED (
      SELECT id FROM onboarding_document_proposal
      WHERE id = ${proposal.id} AND project_id = ${draft.projectId} AND draft_id = ${draft.deploymentDraftId}
        AND proposal_json = ${JSON.stringify(previous ?? null)}::jsonb
      FOR UPDATE
    ), working AS (
      UPDATE semantic_draft SET revision = revision + ${bump ? 1 : 0},
        schema_json = ${JSON.stringify(schema)}::jsonb,
        updated_by_user_id = CASE WHEN ${bump} THEN ${userId} ELSE updated_by_user_id END,
        updated_at = CASE WHEN ${bump} THEN now() ELSE updated_at END
      WHERE ${writable(draft.projectId, draft.deploymentDraftId, draft.revision)}
        AND schema_json = ${JSON.stringify(draft.schema)}::jsonb
        AND (${previous === undefined} OR EXISTS (SELECT 1 FROM locked))
      RETURNING project_id, deployment_draft_id
    ), saved AS (
      INSERT INTO onboarding_document_proposal (id, project_id, draft_id, proposal_json)
      SELECT ${proposal.id}, w.project_id, w.deployment_draft_id, ${JSON.stringify(proposal)}::jsonb FROM working w
      ON CONFLICT (id) DO UPDATE SET proposal_json = EXCLUDED.proposal_json
      RETURNING project_id, draft_id
    ), entry AS (
      INSERT INTO onboarding_entry (project_id, draft_id, id, entry_json)
      SELECT saved.project_id, saved.draft_id, ${entry?.id ?? null}, ${JSON.stringify(entry ?? null)}::jsonb FROM saved
      WHERE ${Boolean(entry)}
      ON CONFLICT DO NOTHING
    ) SELECT draft_id FROM saved
  `);
  if (!result.rows.length) throw new SemanticDraftConflictError();
}

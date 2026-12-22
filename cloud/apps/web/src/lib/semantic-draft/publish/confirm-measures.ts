import { readDraftLedger } from "@/lib/semantic-draft/evidence/ledger-store";
import type { SemanticDraft } from "../draft/draft-record";
import { saveMeasureConfirmations } from "../draft/store";
import { plainHeldReason } from "../checks/held-reasons";
import { measureConfirmationFingerprint } from "../checks/measure-confirmations";
import { publicationEligibility } from "../eligibility/publication-eligibility";

export type MeasureRef = { readonly dataset: string; readonly measure: string };

/** Whether the member is an Owner or Admin of the project's organisation, now. */
async function confirmsAsAdmin(projectId: string, userId: string) {
  const { isProjectOwnerOrAdmin } = await import("@/lib/organizations/member-role");
  return isProjectOwnerOrAdmin(projectId, userId);
}

export type ConfirmOutcome = {
  /** Recorded: the checks each confirms (none for a measure that passes: "Looks right"). */
  readonly confirmed: readonly (MeasureRef & { readonly checks: readonly string[] })[];
  /** Not recorded, and why, in the member's words. */
  readonly refused: readonly (MeasureRef & { readonly reason: string })[];
};

/**
 * A member's confirmation of measures, in one write: publishing ones whose
 * remaining checks the app can't run, or recording a review of ones that pass.
 * The rules are the server's, whoever asks (the review buttons or the
 * assistant on the member's request): a measure held for a reason a
 * confirmation can't clear (a failed or unfinished check) is refused.
 */
export async function confirmDraftMeasures(input: {
  readonly draft: SemanticDraft;
  readonly userId: string;
  readonly measures: readonly MeasureRef[];
  /**
   * Whether the member confirms these as correct, which an Owner's or Admin's confirmation
   * makes verified (0014). False for "Accept as unverified": they stay unverified, whoever
   * accepts. The assistant and the review queue confirm, so it defaults to true.
   */
  readonly asVerified?: boolean;
}): Promise<ConfirmOutcome> {
  const { draft } = input;
  const named = (item: MeasureRef) => `${item.dataset}.${item.measure}`;
  const asked = new Set(input.measures.map(named));
  // Judged without any earlier confirmation of these measures, so they're decided afresh.
  const others = (draft.schema.measureConfirmations ?? []).filter(
    (item) => !asked.has(named(item)),
  );
  const eligibility = publicationEligibility(
    { ...draft, schema: { ...draft.schema, measureConfirmations: others } },
    await readDraftLedger(draft.projectId, draft.deploymentDraftId),
  );
  const at = new Date().toISOString();
  const confirmed: (MeasureRef & { checks: string[] })[] = [];
  const refused: (MeasureRef & { reason: string })[] = [];
  for (const item of input.measures) {
    const ref = { dataset: item.dataset, measure: item.measure };
    const fingerprint = measureConfirmationFingerprint(
      draft.contract,
      draft.schema,
      item.dataset,
      item.measure,
    );
    if (!fingerprint) {
      refused.push({ ...ref, reason: "Not in the draft" });
      continue;
    }
    const held = eligibility.held.find(
      (candidate) => candidate.dataset === item.dataset && candidate.measure === item.measure,
    );
    if (held && !held.confirmable) {
      refused.push({
        ...ref,
        reason: [...new Set(held.reasons.map(plainHeldReason))].join("; ") || "Held",
      });
      continue;
    }
    confirmed.push({ ...ref, checks: held?.needsConfirmation ?? [] });
  }
  // Whoever confirms, through the review card or by asking the assistant, is recorded the same way.
  // Only a confirmation as correct can count as verification; accepting as unverified never does.
  const byAdmin =
    confirmed.length && input.asVerified !== false
      ? await confirmsAsAdmin(draft.projectId, input.userId)
      : false;
  if (confirmed.length)
    await saveMeasureConfirmations(draft, [
      ...others,
      ...confirmed.map((item) => ({
        dataset: item.dataset,
        measure: item.measure,
        checks: item.checks,
        fingerprint: measureConfirmationFingerprint(
          draft.contract,
          draft.schema,
          item.dataset,
          item.measure,
        )!,
        userId: input.userId,
        at,
        ...(byAdmin ? { byAdmin: true } : {}),
      })),
    ]);
  return { confirmed, refused };
}

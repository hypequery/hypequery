import { anchorFingerprint } from "@/lib/semantic-draft/checks/anchor-search";
import {
  currentDocumentEntries,
  readDocumentProposals,
} from "../documents/document-decision-store";
import { measureCheckFingerprint } from "@hypequery/onboard-engine/measure-checks";
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { onboardingEntries, onboardingLedgerReleases, semanticDrafts } from "@/db/schema";
import type { OnboardingEntry } from "../ledger/ledger";

export async function readDraftLedger(
  projectId: string,
  draftId: string,
): Promise<OnboardingEntry[]> {
  const [draft] = await db
    .select({
      ids: semanticDrafts.onboardingEntryIds,
      contract: semanticDrafts.contract,
      schema: semanticDrafts.schema,
      setupAnswers: semanticDrafts.setupAnswers,
    })
    .from(semanticDrafts)
    .where(
      and(eq(semanticDrafts.projectId, projectId), eq(semanticDrafts.deploymentDraftId, draftId)),
    );
  if (!draft) return [];
  const rows = await db
    .select({ entry: onboardingEntries.entry })
    .from(onboardingEntries)
    .where(and(eq(onboardingEntries.projectId, projectId), eq(onboardingEntries.draftId, draftId)));
  const documentEntries = currentDocumentEntries(await readDocumentProposals(projectId, draftId));
  const ids = new Set([...draft.ids, ...documentEntries.map((entry) => entry.id)]);
  const fingerprint = measureCheckFingerprint(draft.contract, draft.schema);
  return rows.map(({ entry }): OnboardingEntry => {
    if (!ids.has(entry.id)) return { ...entry, status: "superseded" };
    if (
      entry.logicalKey.startsWith("anchor:") &&
      (!draft.setupAnswers?.anchor ||
        entry.fingerprint !==
          anchorFingerprint(draft.contract, draft.setupAnswers.anchor, draft.schema))
    )
      return { ...entry, status: "stale", confidence: "low" };
    if (
      (entry.logicalKey.startsWith("measure:") || /^semantics:M[34]:/.test(entry.logicalKey)) &&
      entry.fingerprint !== fingerprint
    )
      return { ...entry, status: "stale", confidence: "low" };
    return entry;
  });
}

export async function readPublishedLedger(
  projectId: string,
  releaseIdentity: string,
): Promise<OnboardingEntry[]> {
  const [row] = await db
    .select({ entries: onboardingLedgerReleases.entries })
    .from(onboardingLedgerReleases)
    .where(
      and(
        eq(onboardingLedgerReleases.projectId, projectId),
        eq(onboardingLedgerReleases.releaseIdentity, releaseIdentity),
      ),
    );
  return row?.entries ?? [];
}

/** Entry id → the entry as `readDraftLedger` reads it (stale where its proof no longer matches). */
export async function readDraftLedgerStatus(projectId: string, draftId: string) {
  return Object.fromEntries(
    (await readDraftLedger(projectId, draftId))
      .filter((entry) => entry.status !== "superseded")
      .map((entry) => [entry.id, entry]),
  );
}

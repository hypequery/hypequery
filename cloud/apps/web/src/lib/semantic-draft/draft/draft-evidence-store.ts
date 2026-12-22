import {
  mergeColumnSemantics,
  type ColumnSemantics,
} from "@hypequery/onboard-engine/column-semantics";
import {
  measureCheckFingerprint,
  type MeasureCheck,
} from "@hypequery/onboard-engine/measure-checks";
import type { MeasureConfirmation } from "../checks/measure-confirmations";
import { schemaFingerprint } from "@/lib/semantic-draft/ledger/ledger-records";
import type { SetupAnswers } from "../setup/setup-answers";
import type { OnboardingResolution } from "@/lib/semantic-draft/issues/issues";
import type { ProtocolDeploymentContractAnyVersion } from "@hypequery/protocol";
import { type DiscoveredSchema } from "@hypequery/onboard-engine/introspection";
import {
  SemanticDraftConflictError,
  SemanticDraftNotFoundError,
  readDraft,
  writeWorkingCopy,
  type SemanticDraft,
} from "./draft-record";

/*
 * The working copy's version is its revision plus its contract and schema.
 * One rule for every writer here: a write that replaces `schema_json` guards on
 * the schema it was computed from, whether or not it bumps the revision. Writes
 * that do not bump (measure checks, confirmations) also guard on revision and
 * contract; a write that changes `contract_json` always bumps the revision.
 */

/** One CAS writes the whole answered batch and its deterministic edits, never a partial batch. */
export async function saveOnboardingAnswers(
  projectId: string,
  draftId: string,
  expectedRevision: number,
  userId: string,
  contract: ProtocolDeploymentContractAnyVersion,
  resolutions: readonly OnboardingResolution[],
): Promise<void> {
  const draft = await readDraft(projectId, draftId);
  if (!draft) throw new SemanticDraftNotFoundError();
  // Bind each decision to the schema on which it was first made.
  const bound = resolutions.map((resolution) => ({
    ...resolution,
    schemaFingerprint:
      resolution.schemaFingerprint ?? schemaFingerprint(draft.schema, resolution.table),
  }));
  await writeWorkingCopy(draft, {
    set: { contract, resolutions: bound },
    author: userId,
    expectedRevision,
  });
}

/** Same project/draft guards and revision CAS as model edits. */
export async function saveSetupAnswers(
  projectId: string,
  draftId: string,
  expectedRevision: number,
  userId: string,
  setupAnswers: SetupAnswers,
): Promise<void> {
  const draft = await readDraft(projectId, draftId);
  if (!draft || draft.revision !== expectedRevision) throw new SemanticDraftConflictError();
  const schema = { ...draft.schema };
  if (JSON.stringify(draft.setupAnswers?.anchor) !== JSON.stringify(setupAnswers.anchor))
    delete schema.anchorSearch;
  await writeWorkingCopy(draft, {
    set: { setupAnswers, schema },
    author: userId,
    guard: { schema: "current", contract: true, setupAnswers: true },
  });
}

/** Persist derived proof only for the exact model/schema that ran, without changing its model revision. */
export async function saveMeasureChecks(
  draft: SemanticDraft,
  checks: readonly MeasureCheck[],
): Promise<void> {
  const fingerprint = measureCheckFingerprint(draft.contract, draft.schema);
  if (checks.some((check) => check.fingerprint !== fingerprint))
    throw new SemanticDraftConflictError();
  await writeWorkingCopy(draft, {
    set: { schema: { ...draft.schema, measureChecks: checks } },
    guard: { contract: true, schema: "current" },
  });
}

/** Records confirmations with the same guards as measure proof: the exact model and schema read. */
export async function saveMeasureConfirmations(
  draft: SemanticDraft,
  confirmations: readonly MeasureConfirmation[],
): Promise<void> {
  await writeWorkingCopy(draft, {
    set: { schema: { ...draft.schema, measureConfirmations: confirmations } },
    guard: { contract: true, schema: "current" },
  });
}

/**
 * Compare-and-swap keeps a long-running verification from replacing newer
 * schema or decisions. `baseSchema` is the schema the check ran over: evidence
 * written since without a revision bump (measure checks, confirmations) makes
 * this a conflict instead of being dropped.
 */
export async function saveGrainCheckSchema(
  projectId: string,
  draftId: string,
  expectedRevision: number,
  userId: string,
  schema: DiscoveredSchema,
  baseSchema: DiscoveredSchema,
): Promise<void> {
  const draft = await readDraft(projectId, draftId);
  if (!draft || draft.revision !== expectedRevision) throw new SemanticDraftConflictError();
  await writeWorkingCopy(draft, {
    set: { schema },
    author: userId,
    guard: { schema: baseSchema },
  });
}

/** Explicit semantic review updates proof and its ledger in one guarded write. */
export async function saveColumnSemantics(
  draft: SemanticDraft,
  report: ColumnSemantics,
  userId: string,
): Promise<void> {
  if (report.fingerprint !== measureCheckFingerprint(draft.contract, draft.schema))
    throw new SemanticDraftConflictError();
  const schema = {
    ...draft.schema,
    columnSemantics: mergeColumnSemantics(draft.schema.columnSemantics, report, draft.contract),
  };
  await writeWorkingCopy(draft, {
    set: { schema },
    author: userId,
    guard: { contract: true, schema: "current" },
  });
}

/** Observations, explicit acceptance and immutable evidence commit together for the exact checked snapshot. */
export async function saveJoinCandidates(
  draft: SemanticDraft,
  schema: DiscoveredSchema,
  userId: string,
  contract?: ProtocolDeploymentContractAnyVersion,
): Promise<void> {
  await writeWorkingCopy(draft, {
    set: { schema, contract },
    author: userId,
    guard: { schema: "current", contract: true },
  });
}

/**
 * Customer-only evidence (an anchor search, number checks) and its ledger
 * entries, under CAS. It never edits the model; snapshot and setup-anchor
 * changes reject the complete write.
 */
export async function saveDraftEvidence(
  draft: SemanticDraft,
  schema: DiscoveredSchema,
  userId: string,
): Promise<void> {
  await writeWorkingCopy(draft, {
    set: { schema },
    author: userId,
    guard: { schema: "current", contract: true, setupAnswers: true },
  });
}

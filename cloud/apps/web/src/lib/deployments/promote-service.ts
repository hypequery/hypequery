import { and, eq } from "drizzle-orm";

import { db } from "@/db";
import { deploymentDrafts, projects } from "@/db/schema";
import { projectProtocolTarget } from "@/lib/projects/protocol-target";
import { readPublishedDeploymentContract } from "@/lib/control-plane/active-contract";
import { withDraftPromotion } from "@/lib/control-plane/drafts";
import {
  draftPromotionCompleted,
  postgresDeploymentActivationRegistry,
  readVerifiedStoredDeploymentRelease,
  type DeploymentActivationRefusal,
} from "@/lib/control-plane/postgres";
import { withVersionActivation } from "@/lib/control-plane/version-activation";
import { ensureCodeDraftChecks } from "@/lib/deployments/code-draft-check-store";
import { codeDraftChecksBlockedReason } from "@/lib/deployments/code-draft-checks";
import { markDeploymentOperationLive } from "@/lib/control-plane/deployment-operations";
import { versionForActivation } from "@/lib/deployments/versions";
import { heldMeasureIssues } from "@/lib/semantic-draft/checks/held-measure-issues";
import { readDraftLedger, readDraftLedgerStatus } from "@/lib/semantic-draft/evidence/ledger-store";
import { publicationPlan } from "@/lib/semantic-draft/publish/publication-plan";
import type { GateIssue } from "@/lib/semantic-draft/checks/gate-types";
import type { HeldMeasure } from "@/lib/semantic-draft/eligibility/partial-selection";
import { draftIdentityOf } from "@/lib/semantic-draft/publish/publish";
import { readDraft } from "@/lib/semantic-draft/draft/store";
import { businessContextIdentity } from "@/lib/semantic-draft/draft/business-context";

export type PromoteDraftInput = {
  readonly organizationId: string;
  readonly userId: string;
  readonly draftId: string;
  /** The exact release the caller reviewed, never "whatever is latest". */
  readonly releaseIdentity: string;
  /** The live revision the caller saw; null when nothing is live yet. */
  readonly expectedRevision: string | null;
  /** Chat drafts: the working-copy revision the caller reviewed. */
  readonly expectedWorkingRevision?: number;
  /** When set, the draft must belong to this project. */
  readonly projectId?: string;
  /**
   * The user agreed that publishing this code draft replaces a model built in
   * the app, after which the project is managed in code (decision 0020 §5).
   */
  readonly takeOwnership?: boolean;
};

type Activation = Extract<
  Awaited<ReturnType<typeof postgresDeploymentActivationRegistry.activate>>,
  { activation: unknown }
>["activation"];

export type PromoteOutcome =
  | { readonly status: "not-found" }
  | { readonly status: "release-changed" }
  | { readonly status: "base-changed" }
  | { readonly status: "working-changed" }
  | {
      readonly status: "not-verified-subset";
      readonly held: readonly HeldMeasure[];
      readonly blockingReasons: readonly string[];
    }
  | { readonly status: "checks-failed"; readonly error: string; readonly failures: unknown }
  | { readonly status: "held-measures"; readonly issues: readonly GateIssue[] }
  | { readonly status: "empty" }
  | {
      readonly status: "conflict";
      readonly current: unknown;
      readonly reason: DeploymentActivationRefusal;
    }
  /** A code draft over an app-built model, without `takeOwnership`. */
  | { readonly status: "ownership-change" }
  | {
      readonly status: "activated" | "already-active";
      readonly activation: Activation;
      readonly draftArchived: boolean;
      readonly version: Awaited<ReturnType<typeof versionForActivation>> | undefined;
    };

/** The working copy's documents are the ones the saved bundle carries. */
function sameDocuments(
  profile: Parameters<typeof businessContextIdentity>[0],
  manifest: { readonly businessContext?: { readonly identity: string } },
) {
  return businessContextIdentity(profile) === (manifest.businessContext?.identity ?? null);
}

/**
 * Publishes a draft's saved release: the same checks for every
 * caller, the dashboard's Review & publish and the operation registry alike.
 * The draft keeps existing; a later save only moves its pointer. Throws Core's
 * `DeploymentActivationError` when it refuses the activation.
 */
export async function promoteDraft(input: PromoteDraftInput): Promise<PromoteOutcome> {
  const draftId = input.draftId;
  const draft = (
    await db
      .select({
        latestReleaseIdentity: deploymentDrafts.latestReleaseIdentity,
        source: deploymentDrafts.source,
        baseRevision: deploymentDrafts.baseRevision,
        projectId: projects.id,
        project: projects.protocolName,
      })
      .from(deploymentDrafts)
      .innerJoin(projects, eq(deploymentDrafts.projectId, projects.id))
      .where(
        and(eq(deploymentDrafts.id, draftId), eq(projects.organizationId, input.organizationId)),
      )
      .limit(1)
  )[0];
  if (!draft || (input.projectId !== undefined && draft.projectId !== input.projectId)) {
    return { status: "not-found" };
  }
  if (draft.latestReleaseIdentity !== input.releaseIdentity) return { status: "release-changed" };
  if (draft.baseRevision !== input.expectedRevision) {
    // A retry of a promotion that already committed moved the draft's base to
    // the revision it published: report it as already active, not as a conflict.
    const current = await postgresDeploymentActivationRegistry.current(
      projectProtocolTarget(draft.project),
    );
    if (
      current &&
      (await draftPromotionCompleted({
        draftId,
        releaseIdentity: input.releaseIdentity,
        current,
        previousRevision: input.expectedRevision,
      }))
    ) {
      return published(draftId, "already-active", current);
    }
    return { status: "base-changed" };
  }

  const [working, saved] = await Promise.all([
    draft.source === "chat" ? readDraft(draft.projectId, draftId) : null,
    readVerifiedStoredDeploymentRelease(input.releaseIdentity),
  ]);
  if (draft.source === "chat") {
    if (!working || input.expectedWorkingRevision !== working.revision) {
      return { status: "working-changed" };
    }
    // The documents publish with the contract (business-context.json): a saved
    // release whose documents the working copy has since changed would publish the
    // old ones, so it is saved again first, as an unsaved contract change is.
    if (saved && !sameDocuments(working.businessProfile, saved.bundle.manifest)) {
      return { status: "working-changed" };
    }
    // The plan weighs Production only for a partial release.
    const previous = draft.baseRevision
      ? await readPublishedDeploymentContract(
          projectProtocolTarget(draft.project),
          draft.baseRevision,
        )
      : null;
    // Same answer as the review page and save (publication-plan.ts).
    const selection = publicationPlan(
      working,
      await readDraftLedger(draft.projectId, draftId),
      previous?.deployment,
    ).eligibility;
    if (
      !saved ||
      !selection.contract ||
      draftIdentityOf(selection.contract) !== draftIdentityOf(saved.bundle.contract)
    ) {
      return {
        status: "not-verified-subset",
        held: selection.held,
        blockingReasons: selection.blockingReasons,
      };
    }
  }
  // Code drafts: the app's number checks run before activation, here if the
  // review never ran them, and a failure refuses it as it holds an app draft's measure.
  if (draft.source === "code" && saved && saved.projectId === draft.projectId) {
    const checks = await ensureCodeDraftChecks({
      target: projectProtocolTarget(draft.project),
      projectId: draft.projectId,
      releaseIdentity: input.releaseIdentity,
      contract: saved.bundle.contract,
    });
    const blocked = codeDraftChecksBlockedReason(checks);
    if (blocked) return { status: "checks-failed", error: blocked, failures: checks.failures };
  }
  if (draft.source === "code" && input.takeOwnership !== true) {
    const { readCurrentDeploymentGuardState } =
      await import("@/lib/control-plane/deployment-guard-store");
    const live = await readCurrentDeploymentGuardState(draft.projectId);
    if (live.cloudAuthored && live.releaseIdentity !== input.releaseIdentity) {
      return { status: "ownership-change" };
    }
  }
  const held =
    working && saved
      ? heldMeasureIssues(saved.bundle.contract, working.onboardingResolutions, working.schema)
      : [];
  if (held.length) return { status: "held-measures", issues: held };
  if (saved && saved.bundle.contract.datasets.length === 0) return { status: "empty" };
  const archiveWorkingRevision =
    working &&
    !working.archived &&
    saved &&
    draftIdentityOf(working.contract) === draftIdentityOf(saved.bundle.contract) &&
    sameDocuments(working.businessProfile, saved.bundle.manifest)
      ? working.revision
      : undefined;
  const result = await withVersionActivation({ userId: input.userId }, () =>
    withDraftPromotion(
      {
        draftId,
        baseRevision: draft.baseRevision,
        archiveWorkingRevision,
        expectedWorkingRevision:
          draft.source === "chat" ? input.expectedWorkingRevision : undefined,
        expectedWorkingSchema: working?.schema,
        takeOwnership: input.takeOwnership === true,
        readLedgerStatus: readDraftLedgerStatus,
      },
      () =>
        postgresDeploymentActivationRegistry.activate({
          target: projectProtocolTarget(draft.project),
          releaseIdentity: input.releaseIdentity,
          expectedRevision: input.expectedRevision,
          ...(input.expectedWorkingRevision === undefined
            ? {}
            : { expectedWorkingRevision: input.expectedWorkingRevision }),
        }),
    ),
  );
  if (result.status === "conflict") {
    return { status: "conflict", current: result.current, reason: result.reason };
  }
  await markDeploymentOperationLive(input.releaseIdentity).catch((operationError) => {
    console.error("Could not update deployment operation.", operationError);
  });
  const outcome = await published(draftId, result.status, result.activation);
  // Corrections fixed in this draft are released in the new version, and the verified
  // answers they settled become active. A draft whose model was already live ("already-active")
  // is archived as published too, so its corrections are released in the live version rather
  // than left in a draft nobody can open. Publication has committed: this never fails it.
  if ((outcome.status === "activated" || outcome.status === "already-active") && outcome.version)
    await import("@/lib/chat-record/feedback")
      .then((feedback) =>
        feedback.releaseDraftCorrections({
          projectId: draft.projectId,
          draftId,
          version: outcome.version!.number,
          releaseIdentity: input.releaseIdentity,
        }),
      )
      .catch((releaseError: unknown) =>
        console.error("Could not release the draft's corrections.", {
          name: (releaseError as Error)?.name,
        }),
      );
  return outcome;
}

async function published(
  draftId: string,
  status: "activated" | "already-active",
  activation: Activation,
): Promise<PromoteOutcome> {
  return {
    status,
    activation,
    draftArchived: await db
      .select({ archivedAt: deploymentDrafts.archivedAt })
      .from(deploymentDrafts)
      .where(eq(deploymentDrafts.id, draftId))
      .limit(1)
      .then((rows) => Boolean(rows[0]?.archivedAt))
      .catch(() => false),
    // Publication has committed; a failed lookup must not report it as failed.
    version: await versionForActivation(activation.revision).catch((versionError) => {
      console.error("Could not read the published version.", versionError);
      return undefined;
    }),
  };
}

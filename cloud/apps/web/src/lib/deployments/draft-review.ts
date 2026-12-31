import { readCurrentDeploymentGuardState } from "@/lib/control-plane/deployment-guard-store";
import { publicationPlan } from "@/lib/semantic-draft/publish/publication-plan";
import { readDraftLedger } from "@/lib/semantic-draft/evidence/ledger-store";
import { prepareAuthoredContract } from "@/lib/contracts";
import { readVerifiedStoredDeploymentRelease } from "@/lib/control-plane/postgres";
import {
  readBundleBusinessContext,
  readPublishedDeploymentContract,
} from "@/lib/control-plane/active-contract";
import { readDraft } from "@/lib/semantic-draft/draft/store";
import { draftIdentityOf } from "@/lib/semantic-draft/publish/publish";
import { diffContracts } from "@/lib/semantic-draft/review/diff";
import { diffBusinessProfiles } from "@/lib/semantic-draft/review/document-diff";
import { protocolContextToBusinessProfile } from "@/lib/semantic-draft/draft/business-context";
import { EMPTY_CONTRACT } from "@/lib/semantic-draft/contract/draft-contract";
import { readProjectTables } from "@/lib/customer-access/project-tables-store";
import { unscopedDatasets } from "@/lib/customer-access/unscoped-datasets";
import { versionForActivation } from "./versions";
import { readCodeDraftChecks } from "./code-draft-check-store";
import { draftStatus, hasWorkingChanges, isDraftBehind } from "./draft-status";
import { codeDraftChecksBlockedReason } from "./code-draft-checks";
import type { loadDraftResource } from "./draft-resource";

type AuthorizedDraft = NonNullable<Awaited<ReturnType<typeof loadDraftResource>>>;

/** Freeze the two reviewed identities; promotion performs its own final CAS. */
export async function readDraftReview(auth: AuthorizedDraft) {
  const releaseIdentity = auth.named.latestReleaseIdentity;
  if (!Number.isSafeInteger(auth.publishedVersionCounter) || auth.publishedVersionCounter < 0)
    return undefined;
  const expectedRevision = auth.target.project.currentRevision;
  const [saved, published, version, working, codeChecks] = await Promise.all([
    releaseIdentity ? readVerifiedStoredDeploymentRelease(releaseIdentity) : undefined,
    expectedRevision
      ? readPublishedDeploymentContract(auth.target.target, expectedRevision)
      : undefined,
    expectedRevision ? versionForActivation(expectedRevision) : undefined,
    auth.named.source === "chat" ? readDraft(auth.target.project.id, auth.draftId) : null,
    auth.named.source === "code" && releaseIdentity ? readCodeDraftChecks(releaseIdentity) : null,
  ]);
  if (
    (releaseIdentity && (!saved || saved.projectId !== auth.target.project.id)) ||
    (!saved && !working) ||
    (expectedRevision && !published)
  )
    return undefined;
  const before = published?.deployment ?? EMPTY_CONTRACT;
  const savedContract = saved?.bundle.contract;
  const stale = isDraftBehind(auth.named.baseRevision, expectedRevision);
  // The contract or the documents (business context, KPIs, glossary): either means
  // Publish saves the working copy first, so its bundle carries both.
  const workingChanges = hasWorkingChanges(working, {
    contractIdentity: savedContract ? prepareAuthoredContract(savedContract).identity : null,
    contextIdentity: saved?.bundle.manifest.businessContext?.identity ?? null,
  });
  const after = workingChanges && working ? working.contract : savedContract!;
  // The documents publish exactly as the contract does: the working copy's when it
  // would be saved first, otherwise the saved bundle's business-context.json.
  const savedContext =
    workingChanges && working
      ? undefined
      : saved
        ? await readBundleBusinessContext(saved.bundle.identity, saved.bundle.manifest)
        : undefined;
  // The bundle declares documents it couldn't read: comparing nothing would show every
  // document as removed, so the review fails as an unreadable release does.
  if (!(workingChanges && working) && saved?.bundle.manifest.businessContext && !savedContext)
    return undefined;
  const afterProfile =
    workingChanges && working
      ? (working.businessProfile ?? {})
      : protocolContextToBusinessProfile(savedContext);
  const archived = Boolean(auth.named.archivedAt || working?.archived);
  // The same status the drafts list shows (draft-status.ts).
  const status = draftStatus({
    archived,
    latestReleaseIdentity: releaseIdentity,
    currentReleaseIdentity: published?.releaseIdentity ?? null,
    baseRevision: auth.named.baseRevision,
    currentRevision: expectedRevision,
    workingChanges,
  });
  let blockedReason: string | null = null;
  if (status === "archived") blockedReason = "This draft is archived.";
  else if (stale)
    blockedReason =
      "Production has changed since this draft was created. Update the draft before publishing.";
  else if (status === "live") blockedReason = "This saved model is already in production.";
  else if (after.datasets.length === 0) blockedReason = "Add a dataset before publishing.";
  else if (auth.publishedVersionCounter >= 2147483647)
    blockedReason = "The project's version counter is full.";
  // One answer to "what can publish", shared with save and promote (publication-plan.ts).
  const plan = working
    ? publicationPlan(
        working,
        await readDraftLedger(auth.target.project.id, auth.draftId),
        published?.deployment,
      )
    : null;
  // Held is its own state: unsaved changes or a draft not staged yet are not "held".
  if (!blockedReason && plan?.held.length) {
    const count = `${plan.held.length} measure${plan.held.length === 1 ? " is" : "s are"} held pending independent verification.`;
    blockedReason = plan.readyOnly
      ? `${count} Publish sends the others live; held ones stay in this draft.`
      : `${count} ${plan.eligibility.blockingReasons[0] ?? "Fix them in the draft before publishing."}`;
  }
  // Code drafts: a failed number check holds the release, as it holds an app
  // draft's measure; there is no subset to publish, so the code must change.
  if (!blockedReason) blockedReason = codeDraftChecksBlockedReason(codeChecks);
  const codeChecksPending = auth.named.source === "code" && Boolean(releaseIdentity) && !codeChecks;
  // Publishing a code draft over a model built in the app moves the project to
  // code (decision 0020 §5): the confirmation says so, and sends takeOwnership.
  const replacesCloudModel =
    auth.named.source === "code" &&
    Boolean(expectedRevision) &&
    (await readCurrentDeploymentGuardState(auth.target.project.id)).cloudAuthored;
  // The staged release is exactly what the plan would publish.
  const stagedIsPlanned =
    !plan ||
    (savedContract !== undefined && plan.releaseIdentity === draftIdentityOf(savedContract));
  // Only the ready measures would go live: warn about those datasets, not the whole draft's.
  const publishes = (plan?.readyOnly && plan.eligibility.contract) || after;
  // A code draft has no scan of its own; the project may have one from the app.
  const scanned = working?.schema ?? (await readProjectTables(auth.target.project.id));
  return {
    heldMeasures: plan?.held ?? [],
    /** Some measures are held and the rest can go live on their own. */
    readyOnly: Boolean(plan?.readyOnly && !archived && !stale),
    draftId: auth.draftId,
    name: auth.named.name,
    source: auth.named.source,
    releaseIdentity: releaseIdentity ?? "",
    workingRevision: working?.revision ?? null,
    workingIdentity: working ? draftIdentityOf(working.contract) : null,
    canPrepare: Boolean(
      workingChanges &&
      working &&
      !archived &&
      !stale &&
      after.datasets.length &&
      auth.publishedVersionCounter < 2147483647,
    ),
    expectedRevision,
    /** A code draft that would replace a model built in the app; publishing makes the project code-owned. */
    replacesCloudModel,
    baseRevision: auth.named.baseRevision,
    publishedVersion: version?.label ?? null,
    nextVersion: `v${auth.publishedVersionCounter + 1}`,
    stale,
    workingChanges,
    archived,
    status,
    blockedReason,
    /** Code drafts: the app's number checks on the saved release; null until they run. */
    codeChecks,
    codeChecksPending,
    /** Datasets holding customers' rows that any API key could read; a warning, never a block. */
    unscopedDatasets: unscopedDatasets(publishes, scanned),
    canPublish: blockedReason === null && !workingChanges && stagedIsPlanned && !codeChecksPending,
    before,
    after,
    diff: diffContracts(before, after),
    /** The business context, KPIs and glossary, Production against what publishes. */
    documents: diffBusinessProfiles(
      protocolContextToBusinessProfile(published?.businessContext),
      afterProfile,
    ),
  };
}
export type DraftReview = NonNullable<Awaited<ReturnType<typeof readDraftReview>>>;

import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { eq, inArray } from "drizzle-orm";
import { prepareProtocolDeploymentContract } from "@hypequery/protocol";
import { db } from "@/db";
import {
  deploymentActivations,
  deploymentDrafts,
  onboardingEntries,
  projects,
  semanticDrafts,
} from "@/db/schema";
import { readDraft, saveDraftContract } from "@/lib/semantic-draft/draft/store";
import { buildChatBundle } from "@/lib/semantic-draft/publish/publish";
import { publicationEligibility } from "@/lib/semantic-draft/eligibility/publication-eligibility";
import { measureCheckFingerprint } from "@hypequery/onboard-engine/measure-checks";
import {
  documentSourceFingerprint,
  makeDocumentProposal,
  resolveDocumentProposal,
  type DocumentEdit,
} from "@/lib/semantic-draft/documents/document-decisions";
import {
  readDocumentProposals,
  writeDocumentProposal,
} from "@/lib/semantic-draft/documents/document-decision-store";
import {
  readDraftLedger,
  readPublishedLedger,
  readDraftLedgerStatus,
} from "@/lib/semantic-draft/evidence/ledger-store";
import {
  storeDraftRelease,
  withDraftPromotion,
  withDraftSubmission,
  type DraftSubmission,
} from "@/lib/control-plane/drafts";
import { postgresDeploymentActivationRegistry } from "@/lib/control-plane/postgres";
import { withVersionActivation } from "@/lib/control-plane/version-activation";
import { purgeIsolationRows, seedOrganisation, type SeededOrganisation } from "./fixtures";
vi.mock("@/lib/onboarding/store", () => ({
  recordOnboardingPublication: vi.fn().mockResolvedValue(undefined),
}));
let org: SeededOrganisation;
let draftId: string;
const edit: DocumentEdit = {
  document: "model",
  section: "Revenue",
  change: "override",
  text: "Use invoice counts instead of total value.",
  scope: { tables: [], measures: ["orders.revenue"] },
};
beforeEach(async () => {
  await purgeIsolationRows();
  org = await seedOrganisation("acme");
  const ids = [org.production.id, org.staging.id, org.other.id];
  await db.update(projects).set({ currentRevision: null }).where(inArray(projects.id, ids));
  await db.delete(deploymentActivations).where(inArray(deploymentActivations.projectId, ids));
  draftId = randomUUID();
  await db.insert(deploymentDrafts).values({
    id: draftId,
    projectId: org.production.id,
    name: "Document decisions",
    source: "chat",
    createdByUserId: org.ownerId,
  });
  const contract = prepareProtocolDeploymentContract({
    kind: "hypequery-deployment",
    version: 2,
    datasets: [
      {
        name: "orders",
        source: "orders",
        description: "Orders",
        tenant: { kind: "not-required" },
        dimensions: [],
        measures: ["revenue", "other"].map((name) => ({
          name,
          aggregation: "sum",
          field: "amount",
          filters: [],
          label: name,
          description: name,
        })),
        filters: [],
        relationships: [],
        endpoint: {
          access: { kind: "authenticated", roles: [], scopes: [] },
          tenant: { kind: "not-required" },
          path: "/orders",
        },
      },
    ],
  }).contract;
  const schema = {
    database: "default",
    truncated: false,
    tables: [
      {
        name: "orders",
        engine: "MergeTree",
        supported: true,
        comment: "",
        columns: [{ name: "amount", type: "Float64", supported: true, comment: "" }],
      },
    ],
  };
  const fingerprint = measureCheckFingerprint(contract, schema);
  await db.insert(semanticDrafts).values({
    projectId: org.production.id,
    deploymentDraftId: draftId,
    createdByUserId: org.ownerId,
    contract: JSON.parse(JSON.stringify(contract)),
    schema: {
      ...schema,
      measureChecks: contract.datasets[0]!.measures.flatMap((measure) =>
        (["M1", "M2"] as const).map((check) => ({
          dataset: "orders",
          measure: measure.name,
          check,
          applicable: true,
          outcome: "passed" as const,
          reason: "Verified",
          fingerprint,
          proof: {
            sql: "SELECT sum(amount)",
            result: { total: "42" },
            at: new Date().toISOString(),
          },
        })),
      ),
    },
  });
});
afterEach(purgeIsolationRows);
async function propose(change: DocumentEdit["change"] = "override") {
  const draft = (await readDraft(org.production.id, draftId))!;
  const entries = await readDraftLedger(org.production.id, draftId);
  const proposal = makeDocumentProposal({
    id: randomUUID(),
    edit: { ...edit, change },
    draft,
    entries,
    userId: org.ownerId,
    at: new Date().toISOString(),
  });
  await writeDocumentProposal(draft, proposal);
  return { draft, proposal, entries };
}
it("applies an override atomically, retains it across regenerated evidence, and holds only its scoped measures", async () => {
  const { draft, proposal, entries } = await propose();
  expect((await readDraft(org.production.id, draftId))?.revision).toBe(1);
  expect(await readDraftLedger(org.production.id, draftId)).toEqual([]);
  const applied = resolveDocumentProposal({
    draft,
    entries,
    proposal,
    answer: "apply",
    acknowledged: [],
    userId: org.ownerId,
    at: new Date().toISOString(),
  });
  await writeDocumentProposal(draft, applied, proposal);
  let current = (await readDraft(org.production.id, draftId))!;
  expect(current.revision).toBe(2);
  expect(current.schema.measureChecks?.map((check) => check.measure)).toEqual(["other", "other"]);
  expect((await readDocumentProposals(org.production.id, draftId))[0]?.status).toBe("applied");
  await saveDraftContract(
    org.production.id,
    current.contract,
    org.ownerId,
    draftId,
    current.revision,
  );
  current = (await readDraft(org.production.id, draftId))!;
  const ledger = await readDraftLedger(org.production.id, draftId);
  expect(ledger.find((entry) => entry.document?.proposalId === proposal.id)).toMatchObject({
    status: "active",
    confidence: "low",
    proof: null,
  });
  expect(
    publicationEligibility(current, ledger).held.find((measure) => measure.measure === "revenue"),
  ).toBeTruthy();
  expect(publicationEligibility(current, ledger).ready.map((measure) => measure.measure)).toEqual([
    "other",
  ]);
});
it("rejects a sibling project, archived/code-owned drafts and same-revision evidence races without partial writes", async () => {
  const { draft, proposal, entries } = await propose();
  const applied = resolveDocumentProposal({
    draft,
    entries,
    proposal,
    answer: "apply",
    acknowledged: [],
    userId: org.ownerId,
    at: new Date().toISOString(),
  });
  await expect(
    writeDocumentProposal({ ...draft, projectId: org.other.id }, applied, proposal),
  ).rejects.toThrow(/changed/);
  await db
    .update(semanticDrafts)
    .set({ schema: { ...draft.schema, measureChecks: [] } })
    .where(eq(semanticDrafts.deploymentDraftId, draftId));
  await expect(writeDocumentProposal(draft, applied, proposal)).rejects.toThrow(/changed/);
  expect((await readDraft(org.production.id, draftId))?.revision).toBe(1);
  expect((await readDocumentProposals(org.production.id, draftId))[0]?.status).toBe("proposed");
  expect(
    await db.select().from(onboardingEntries).where(eq(onboardingEntries.draftId, draftId)),
  ).toEqual([]);
  const current = (await readDraft(org.production.id, draftId))!;
  await db
    .update(deploymentDrafts)
    .set({ archivedAt: new Date() })
    .where(eq(deploymentDrafts.id, draftId));
  await expect(writeDocumentProposal(current, applied, proposal)).rejects.toThrow(/changed/);
  await db
    .update(deploymentDrafts)
    .set({ archivedAt: null })
    .where(eq(deploymentDrafts.id, draftId));
  await db.update(projects).set({ managedBy: "code" }).where(eq(projects.id, org.production.id));
  await expect(writeDocumentProposal(current, applied, proposal)).rejects.toThrow(/changed/);
});
it("serializes Apply versus Reject so exactly one durable decision wins", async () => {
  const { draft, proposal, entries } = await propose();
  const resolve = (answer: "apply" | "reject") =>
    resolveDocumentProposal({
      draft,
      entries,
      proposal,
      answer,
      acknowledged: [],
      userId: org.ownerId,
      at: new Date().toISOString(),
    });
  const outcomes = await Promise.allSettled([
    writeDocumentProposal(draft, resolve("apply"), proposal),
    writeDocumentProposal(draft, resolve("reject"), proposal),
  ]);
  expect(outcomes.filter((outcome) => outcome.status === "fulfilled")).toHaveLength(1);
  expect(outcomes.filter((outcome) => outcome.status === "rejected")).toHaveLength(1);
  const saved = (await readDocumentProposals(org.production.id, draftId))[0]!;
  const ledger = await readDraftLedger(org.production.id, draftId);
  expect(ledger.filter((entry) => entry.document?.proposalId === proposal.id)).toHaveLength(
    saved.status === "applied" ? 1 : 0,
  );
});
it("freezes accepted document decisions with the release; later unpublished comments cannot change Published", async () => {
  const { draft, proposal, entries } = await propose("comment");
  const applied = resolveDocumentProposal({
    draft,
    entries,
    proposal,
    answer: "apply",
    acknowledged: [],
    userId: org.ownerId,
    at: new Date().toISOString(),
  });
  await writeDocumentProposal(draft, applied, proposal);
  const current = (await readDraft(org.production.id, draftId))!;
  const bundle = buildChatBundle(current.contract, org.production.target);
  const submission: DraftSubmission = { name: current.name };
  await withDraftSubmission(submission, () =>
    storeDraftRelease({
      ...bundle,
      draftName: current.name,
      draftId,
      workingRevision: current.revision,
      access: {
        projectId: org.production.id,
        organizationId: org.organizationId,
        role: "owner",
      },
      principal: { kind: "session", userId: org.ownerId },
      source: "chat",
    }),
  );
  const result = await withVersionActivation({ userId: org.ownerId }, () =>
    withDraftPromotion(
      {
        draftId,
        baseRevision: null,
        expectedWorkingRevision: current.revision,
        expectedWorkingSchema: current.schema,
        readLedgerStatus: readDraftLedgerStatus,
      },
      () =>
        postgresDeploymentActivationRegistry.activate({
          target: org.production.target,
          releaseIdentity: bundle.releaseIdentity,
          expectedRevision: null,
        }),
    ),
  );
  expect(result.status).toBe("activated");
  const frozen = await readPublishedLedger(org.production.id, bundle.releaseIdentity);
  expect(frozen.find((entry) => entry.document?.proposalId === proposal.id)?.claim).toBe(edit.text);
  const after = (await readDraft(org.production.id, draftId))!;
  const nextEntries = await readDraftLedger(org.production.id, draftId);
  const next = makeDocumentProposal({
    id: randomUUID(),
    edit: { ...edit, change: "comment", text: "An unpublished follow-up" },
    draft: after,
    entries: nextEntries,
    userId: org.ownerId,
    at: new Date().toISOString(),
  });
  await writeDocumentProposal(after, next);
  const accepted = resolveDocumentProposal({
    draft: after,
    entries: nextEntries,
    proposal: next,
    answer: "apply",
    acknowledged: [],
    userId: org.ownerId,
    at: new Date().toISOString(),
  });
  await writeDocumentProposal(after, accepted, next);
  expect(await readPublishedLedger(org.production.id, bundle.releaseIdentity)).toEqual(frozen);
  expect(
    documentSourceFingerprint(
      (await readDraft(org.production.id, draftId))!,
      await readDraftLedger(org.production.id, draftId),
    ),
  ).not.toBe(proposal.sourceFingerprint);
});

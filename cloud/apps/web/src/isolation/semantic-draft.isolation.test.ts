import {
  measureCheckFingerprint,
  type MeasureCheck,
} from "@hypequery/onboard-engine/measure-checks";
import {
  readDraftLedger,
  readPublishedLedger,
  readDraftLedgerStatus,
} from "@/lib/semantic-draft/evidence/ledger-store";
import type { OnboardingResolution } from "@/lib/semantic-draft/issues/issues";
import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  prepareProtocolDeploymentBundleManifest,
  prepareProtocolDeploymentContract,
  prepareProtocolDeploymentReleaseEnvelope,
  type ProtocolDeploymentReleaseTarget,
} from "@hypequery/protocol";
import { eq, inArray, sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/db";
import {
  deploymentActivations,
  deploymentDrafts,
  deploymentReleases,
  semanticDrafts,
  projects,
} from "@/db/schema";
import { claimProjectAuthoringSource } from "@/lib/control-plane/authoring";
import { readActiveDeploymentContract } from "@/lib/control-plane/active-contract";
import {
  postgresDeploymentActivationRegistry,
  postgresDeploymentSubmissionStore,
  readVerifiedStoredDeploymentRelease,
} from "@/lib/control-plane/postgres";
import { toPlainJson } from "@/lib/plain-json";
import { measureConfirmationFingerprint } from "@/lib/semantic-draft/checks/measure-confirmations";
import type { ProvisionedDeploymentTarget } from "@/lib/projects/provisioning";
import { storeDraftRelease, withDraftPromotion } from "@/lib/control-plane/drafts";
import { withDeploymentSubmissionGuard } from "@/lib/control-plane/deployment-guard";
import { withVersionActivation } from "@/lib/control-plane/version-activation";
import { buildChatBundle, type ChatBundle } from "@/lib/semantic-draft/publish/publish";
import {
  resetDataModel,
  startFromLive,
  saveDraftContract,
  loadOrCreateDraft,
  saveOnboardingAnswers,
  saveSetupAnswers,
  saveMeasureChecks,
  saveMeasureConfirmations,
  saveGrainCheckSchema,
  saveJoinCandidates,
  saveDraftEvidence,
  readDraft,
} from "@/lib/semantic-draft/draft/store";
import {
  contract,
  purgeIsolationRows,
  seedOrganisation,
  type SeededOrganisation,
} from "./fixtures";

/**
 * Chat drafts, promote, and the removed managed-by lock, against a real
 * migrated Postgres.
 */

const telemetry = vi.hoisted(() => ({ publication: vi.fn().mockResolvedValue(undefined) }));
vi.mock("@/lib/onboarding/store", () => ({ recordOnboardingPublication: telemetry.publication }));

let acme: SeededOrganisation;
let bundleDirectory: string;

beforeEach(async () => {
  vi.clearAllMocks();
  await purgeIsolationRows();
  acme = await seedOrganisation("acme");
  // The fixtures' activations are placeholders the real registry would reject,
  // so start every project with nothing live, as a new chat user would.
  const projectIds = [acme.production.id, acme.staging.id, acme.other.id];
  await db.update(projects).set({ currentRevision: null }).where(inArray(projects.id, projectIds));
  await db
    .delete(deploymentActivations)
    .where(inArray(deploymentActivations.projectId, projectIds));
  bundleDirectory = await mkdtemp(path.join(tmpdir(), "hq-semantic-draft-"));
});

afterEach(async () => {
  await purgeIsolationRows();
  await rm(bundleDirectory, { recursive: true, force: true });
});

function sha256(bytes: Uint8Array) {
  return createHash("sha256").update(bytes).digest("hex");
}

/** The two-file bundle a chat publish stores: bundle.json and deployment.json. */
function release(target: ProtocolDeploymentReleaseTarget, table: string) {
  const prepared = prepareProtocolDeploymentContract(contract(table));
  const deploymentBytes = Buffer.from(`${prepared.canonical}\n`);
  const manifest = prepareProtocolDeploymentBundleManifest({
    kind: "hypequery-deployment-bundle",
    version: 1,
    deployment: {
      path: "deployment.json",
      sha256: sha256(deploymentBytes),
      byteLength: deploymentBytes.byteLength,
      identity: prepared.identity,
    },
    artifacts: [],
  });
  const manifestBytes = Buffer.from(`${manifest.canonical}\n`);
  const envelope = prepareProtocolDeploymentReleaseEnvelope({
    kind: "hypequery-deployment-release",
    version: 1,
    bundleIdentity: manifest.identity,
    target,
  });
  return {
    deploymentBytes,
    releaseIdentity: envelope.identity,
    releaseCanonical: envelope.canonical,
    release: envelope.release,
    bundle: {
      identity: manifest.identity,
      manifest: manifest.manifest,
      contract: prepared.contract,
    },
    files: [
      { path: "bundle.json", bytes: manifestBytes },
      { path: "deployment.json", bytes: deploymentBytes },
    ].map(({ path: filePath, bytes }) => ({
      path: filePath,
      sha256: sha256(bytes),
      byteLength: bytes.byteLength,
      contentsBase64: bytes.toString("base64"),
    })),
  };
}

async function deployFromCli(prepared: ReturnType<typeof release>) {
  const directory = await mkdtemp(path.join(bundleDirectory, "bundle-"));
  await writeFile(path.join(directory, "deployment.json"), prepared.deploymentBytes);
  return postgresDeploymentSubmissionStore.accept({
    principal: { kind: "session", userId: acme.ownerId },
    release: prepared.release,
    releaseCanonical: prepared.releaseCanonical,
    releaseIdentity: prepared.releaseIdentity,
    bundle: { ...prepared.bundle, directory },
  });
}

async function releaseSource(releaseIdentity: string) {
  const rows = await db
    .select({ source: deploymentReleases.source })
    .from(deploymentReleases)
    .where(eq(deploymentReleases.identity, releaseIdentity));
  return rows[0]?.source;
}

const principal = () => ({ kind: "session" as const, userId: acme.ownerId });

async function projectOwner(target: ProtocolDeploymentReleaseTarget) {
  const project = (
    await db.select().from(projects).where(eq(projects.protocolName, target.project))
  )[0];
  return project?.managedBy ?? null;
}

/** A CLI deploy as current CLIs send it: the live revision, and whether the user agreed to take over. */
async function deployAsCli(prepared: ReturnType<typeof release>, takeOwnership: boolean) {
  const guard = {
    expectedRevision: await currentRevision(prepared.release.target),
    replaceRestored: false,
    takeOwnership,
  };
  return withDeploymentSubmissionGuard(guard, () => deployFromCli(prepared));
}

function saveDraft(
  projectId: string,
  prepared: ChatBundle,
  draftName: string,
  source: "chat" | "code" = "chat",
  createOnly = false,
) {
  return storeDraftRelease({
    access: { projectId, organizationId: acme.organizationId },
    principal: principal(),
    releaseIdentity: prepared.releaseIdentity,
    releaseCanonical: prepared.releaseCanonical,
    release: prepared.release,
    bundle: prepared.bundle,
    files: prepared.files,
    source,
    draftName,
    createOnly,
  });
}

const draftByName = async (name: string) =>
  (await db.select().from(deploymentDrafts).where(eq(deploymentDrafts.name, name)))[0];

async function insertWorkingCopy(
  env: typeof acme.production,
  original: ReturnType<typeof toPlainJson>,
) {
  const draftId = crypto.randomUUID();
  await db.insert(deploymentDrafts).values({
    id: draftId,
    projectId: env.id,
    name: `draft-${draftId}`,
    source: "chat",
    createdByUserId: acme.ownerId,
  });
  await db.insert(semanticDrafts).values({
    deploymentDraftId: draftId,
    projectId: env.id,
    createdByUserId: acme.ownerId,
    contract: original as never,
    schema: { database: "default", tables: [], truncated: false },
    updatedByUserId: acme.ownerId,
  });
  return draftId;
}

const currentRevision = async (target: ProtocolDeploymentReleaseTarget) =>
  (await postgresDeploymentActivationRegistry.current(target))?.revision ?? null;

async function promote(name: string, expectedRevision: string | null) {
  const draft = await draftByName(name);
  return withDraftPromotion(
    {
      draftId: draft!.id,
      baseRevision: draft!.baseRevision,
      readLedgerStatus: readDraftLedgerStatus,
    },
    () =>
      postgresDeploymentActivationRegistry.activate({
        target: acme.production.target,
        releaseIdentity: draft!.latestReleaseIdentity!,
        expectedRevision,
      }),
  );
}

describe("draft ownership and promotion", () => {
  it("round-trips a chat draft without activating; code may still take over a model that never went live", async () => {
    const env = acme.production;
    const bundle = buildChatBundle(
      prepareProtocolDeploymentContract(contract("chat_orders")).contract,
      env.target,
    );
    await saveDraft(env.id, bundle, "orders");
    expect(await currentRevision(env.target)).toBeNull();
    expect(await releaseSource(bundle.releaseIdentity)).toBe("chat");
    expect(await readVerifiedStoredDeploymentRelease(bundle.releaseIdentity)).toBeDefined();
    // Decision 0020 §5: nothing app-built is live, so no confirmation is needed.
    await expect(deployFromCli(release(env.target, "code_orders"))).resolves.toBe("accepted");
    expect(await projectOwner(env.target)).toBe("code");
    await expect(
      saveDraft(env.id, release(env.target, "code_draft"), "code", "code"),
    ).resolves.toBe("accepted");
  });

  it("keeps a stable draft ID and base when saved again; create-only never overwrites it", async () => {
    const env = acme.production;
    await saveDraft(env.id, release(env.target, "first"), "orders");
    const before = await draftByName("orders");
    await saveDraft(env.id, release(env.target, "second"), "orders");
    const second = await draftByName("orders");
    expect(second?.id).toBe(before?.id);
    expect(second?.baseRevision).toBeNull();
    await expect(
      saveDraft(env.id, release(env.target, "third"), "orders", "chat", true),
    ).rejects.toThrow("already exists");
    expect((await draftByName("orders"))?.latestReleaseIdentity).toBe(
      second?.latestReleaseIdentity,
    );
  });

  it("refuses chat edits and reset-to-live in code projects without changing their working copies", async () => {
    const env = acme.production;
    const original = toPlainJson(
      prepareProtocolDeploymentContract(contract("saved_chat")).contract,
    );
    await deployFromCli(release(env.target, "code_only"));
    const draftId = await insertWorkingCopy(env, original);
    await expect(saveDraft(env.id, release(env.target, "chat"), "chat")).rejects.toThrow(
      "managed in code and can only be published by deploying from there",
    );
    await expect(saveDraftContract(env.id, original, acme.ownerId, draftId, 1)).rejects.toThrow(
      "changed",
    );
    await expect(
      startFromLive(
        { project: { id: env.id }, target: env.target } as ProvisionedDeploymentTarget,
        acme.ownerId,
      ),
    ).rejects.toThrow("read-only");
    const row = (
      await db.select().from(semanticDrafts).where(eq(semanticDrafts.projectId, env.id))
    )[0];
    expect(row?.contract).toEqual(original);
    expect(row?.archivedAt).toBeNull();
  });

  it("refuses the second of two drafts from the same base, even with a fresh expected revision", async () => {
    const env = acme.production;
    await saveDraft(env.id, release(env.target, "first"), "one");
    await saveDraft(env.id, release(env.target, "second"), "two");
    expect((await promote("one", null)).status).toBe("activated");
    expect(telemetry.publication).toHaveBeenCalledExactlyOnceWith(acme.organizationId);
    const current = await currentRevision(env.target);
    expect((await promote("two", current)).status).toBe("conflict");
    expect(telemetry.publication).toHaveBeenCalledTimes(1);
    expect(await currentRevision(env.target)).toBe(current);
    // Publication archives the draft; after reopening it may be edited on the new base.
    expect((await draftByName("one"))?.baseRevision).toBe(current);
    expect((await draftByName("one"))?.archivedAt).not.toBeNull();
    await db
      .update(deploymentDrafts)
      .set({ archivedAt: null })
      .where(eq(deploymentDrafts.id, (await draftByName("one"))!.id));
    await saveDraft(env.id, release(env.target, "third"), "one");
    expect((await promote("one", current)).status).toBe("activated");
  });

  it("serializes concurrent promotion so only one draft can replace a base", async () => {
    const env = acme.production;
    await saveDraft(env.id, release(env.target, "first"), "one");
    await saveDraft(env.id, release(env.target, "second"), "two");
    const outcomes = await Promise.all([promote("one", null), promote("two", null)]);
    expect(outcomes.map((x) => x.status).sort()).toEqual(["activated", "conflict"]);
    expect(telemetry.publication).toHaveBeenCalledExactlyOnceWith(acme.organizationId);
  });

  it("does not let the ordinary activation API bypass draft promotion; plain code deploy still works", async () => {
    const env = acme.production;
    const prepared = release(env.target, "code_draft");
    await saveDraft(env.id, prepared, "code", "code");
    expect(
      (
        await postgresDeploymentActivationRegistry.activate({
          target: env.target,
          releaseIdentity: prepared.releaseIdentity,
          expectedRevision: null,
        })
      ).status,
    ).toBe("conflict");
    expect(await currentRevision(env.target)).toBeNull();
    expect(telemetry.publication).not.toHaveBeenCalled();
    await expect(deployFromCli(prepared)).resolves.toBe("already-exists");
    expect(telemetry.publication).toHaveBeenCalledExactlyOnceWith(acme.organizationId);
    expect(await currentRevision(env.target)).not.toBeNull();
  });

  it("resets linked drafts and releases without leaving foreign-key references", async () => {
    const env = acme.production;
    await saveDraft(env.id, release(env.target, "chat"), "one");
    const draft = await draftByName("one");
    await db.insert(semanticDrafts).values({
      projectId: env.id,
      contract: toPlainJson(prepareProtocolDeploymentContract(contract("chat")).contract),
      schema: { database: "default", tables: [], truncated: false },
      updatedByUserId: acme.ownerId,
      deploymentDraftId: draft!.id,
      createdByUserId: acme.ownerId,
    });
    await promote("one", null);
    await resetDataModel(env.id);
    expect(await readActiveDeploymentContract(env.target)).toBeUndefined();
    for (const table of [semanticDrafts, deploymentReleases, deploymentActivations]) {
      expect(await db.select().from(table).where(eq(table.projectId, env.id))).toHaveLength(0);
    }
    expect(await draftByName("one")).toBeUndefined();
  });

  it("does not claim chat ownership when ClickHouse is not connected", async () => {
    const env = acme.production;
    await expect(
      loadOrCreateDraft(
        { project: { id: env.id }, target: env.target } as ProvisionedDeploymentTarget,
        acme.ownerId,
      ),
    ).rejects.toThrow("Connect ClickHouse");
    const project = (
      await db.select().from(projects).where(eq(projects.protocolName, env.target.project))
    )[0];
    expect(project?.managedBy).toBeNull();
  });

  it("marks an unowned project once across concurrent claims, and a claim never changes an owner", async () => {
    await Promise.all([
      claimProjectAuthoringSource(acme.production.id, "chat"),
      claimProjectAuthoringSource(acme.production.id, "chat"),
    ]);
    expect(await projectOwner(acme.production.target)).toBe("chat");
    await claimProjectAuthoringSource(acme.production.id, "code");
    expect(await projectOwner(acme.production.target)).toBe("chat");
    // A claim marks only its own project, never a sibling.
    expect(await projectOwner(acme.staging.target)).toBeNull();
  });

  it("persists setup context per draft and project with revision CAS and archive guards", async () => {
    const env = acme.production;
    const original = prepareProtocolDeploymentContract(contract("orders")).contract;
    const draftId = await insertWorkingCopy(env, toPlainJson(original));
    const answers = {
      description: "SaaS",
      audiences: ["agents" as const],
      tables: ["orders"],
      priorityMetrics: "MRR",
      anchor: { metric: "MRR", value: "42000 USD", period: "September 2026", source: "Stripe" },
    };
    await saveSetupAnswers(env.id, draftId, 1, acme.ownerId, answers);
    expect((await readDraft(env.id, draftId))?.setupAnswers).toEqual(answers);
    await expect(
      saveSetupAnswers(acme.other.id, draftId, 2, acme.ownerId, answers),
    ).rejects.toThrow();
    await expect(
      saveSetupAnswers(env.id, "00000000-0000-0000-0000-000000000000", 2, acme.ownerId, answers),
    ).rejects.toThrow();
    const outcomes = await Promise.allSettled([
      saveSetupAnswers(env.id, draftId, 2, acme.ownerId, { ...answers, priorityMetrics: "Churn" }),
      saveDraftContract(env.id, original, acme.ownerId, draftId, 2),
    ]);
    expect(outcomes.filter((outcome) => outcome.status === "fulfilled")).toHaveLength(1);
    expect(outcomes.filter((outcome) => outcome.status === "rejected")).toHaveLength(1);
    expect((await readDraft(env.id, draftId))?.revision).toBe(3);
    await db
      .update(deploymentDrafts)
      .set({ archivedAt: new Date() })
      .where(eq(deploymentDrafts.id, draftId));
    await expect(saveSetupAnswers(env.id, draftId, 3, acme.ownerId, answers)).rejects.toThrow();
  });

  it("stores anchor proof atomically, rejects snapshot races, and retires proof when the saved anchor changes", async () => {
    const env = acme.production;
    const original = prepareProtocolDeploymentContract(contract("orders")).contract;
    const draftId = await insertWorkingCopy(env, toPlainJson(original));
    const answers = {
      description: "SaaS",
      audiences: [] as "agents"[],
      tables: ["orders"],
      priorityMetrics: "Revenue",
      anchor: { metric: "Revenue", value: "100", period: "October", source: "Board" },
    };
    await saveSetupAnswers(env.id, draftId, 1, acme.ownerId, answers);
    const draft = (await readDraft(env.id, draftId))!;
    const { anchorFingerprint } = await import("@/lib/semantic-draft/checks/anchor-search");
    const report: import("@/lib/semantic-draft/checks/anchor-search").AnchorSearchReport = {
      anchor: answers.anchor,
      binding: {
        dataset: "orders",
        measure: "total",
        timeField: "created_at",
        sourceTable: "orders",
        from: "2026-10-01T00:00:00Z",
        to: "2026-11-01T00:00:00Z",
        tolerancePct: 1,
        alternatives: [],
      },
      fingerprint: anchorFingerprint(draft.contract, answers.anchor, draft.schema),
      releaseIdentity: "release",
      baseline: {
        changes: [],
        query: { measures: ["total"] },
        status: "measured",
        value: 120,
        delta: 20,
        withinTolerance: false,
        at: "2026-10-24T00:00:00Z",
      },
      variants: [],
      outcome: "mismatch",
      truncated: false,
      at: "2026-10-24T00:00:00Z",
    };
    await saveDraftEvidence(draft, { ...draft.schema, anchorSearch: report }, acme.ownerId);
    const saved = (await readDraft(env.id, draftId))!;
    expect(saved.revision).toBe(3);
    expect(saved.storedContract).toEqual(draft.storedContract);
    expect(saved.schema.anchorSearch).toEqual(report);
    const ledger = await readDraftLedger(env.id, draftId);
    expect(ledger.find((entry) => entry.logicalKey.startsWith("anchor:"))).toMatchObject({
      confidence: "medium",
      proof: { result: { baseline: { delta: 20 } } },
    });
    await db
      .update(semanticDrafts)
      .set({ schema: { ...saved.schema, database: "proof-race" } })
      .where(eq(semanticDrafts.deploymentDraftId, draftId));
    await expect(saveDraftEvidence(saved, saved.schema, acme.ownerId)).rejects.toThrow();
    await expect(
      saveDraftEvidence({ ...saved, projectId: acme.other.id }, saved.schema, acme.ownerId),
    ).rejects.toThrow();
    await saveSetupAnswers(env.id, draftId, 3, acme.ownerId, {
      ...answers,
      anchor: { ...answers.anchor, value: "200" },
    });
    const changed = (await readDraft(env.id, draftId))!;
    expect(changed.schema.anchorSearch).toBeUndefined();
    expect(
      (await readDraftLedger(env.id, draftId)).some(
        (entry) => entry.logicalKey.startsWith("anchor:") && entry.status === "active",
      ),
    ).toBe(false);
  });

  it("commits join observations and ledger atomically, refuses proof-generation races and cross-project writes", async () => {
    const original = prepareProtocolDeploymentContract(contract("orders")).contract;
    const draftId = await insertWorkingCopy(acme.production, toPlainJson(original));
    const draft = (await readDraft(acme.production.id, draftId))!;
    const schema: import("@hypequery/onboard-engine/introspection").DiscoveredSchema = {
      ...draft.schema,
      joinCandidates: {
        fingerprint: "test-scope",
        at: "2026-10-24T00:00:00Z",
        queries: 1,
        omitted: 0,
        candidates: [
          {
            id: "a".repeat(64),
            child: { table: "orders", column: "customer_id" },
            parent: { table: "customers", column: "id" },
            sources: ["name"],
            entityNameMatch: true,
            fingerprint: "test-scope",
            outcome: "proposed",
            reason: "Bounded observed key coverage",
            proof: {
              sql: "SELECT bounded_containment",
              result: { matched_keys: 40 },
              at: "2026-10-24T00:00:00Z",
            },
          },
        ],
      },
    };
    await saveJoinCandidates(draft, schema, acme.ownerId);
    const saved = (await readDraft(acme.production.id, draftId))!;
    expect(saved.revision).toBe(2);
    expect(saved.schema.joinCandidates).toEqual(schema.joinCandidates);
    expect(saved.contract).toEqual(draft.contract);
    const [raw] = await db
      .select({ contract: semanticDrafts.contract })
      .from(semanticDrafts)
      .where(eq(semanticDrafts.deploymentDraftId, draftId));
    expect(raw?.contract).toEqual(original);
    const entries = await readDraftLedger(acme.production.id, draftId);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      kind: "assumption",
      confidence: "medium",
      proof: { sql: "SELECT bounded_containment", result: { matched_keys: 40 } },
    });
    await db
      .update(semanticDrafts)
      .set({ schema: { ...saved.schema, truncated: true } })
      .where(eq(semanticDrafts.deploymentDraftId, draftId));
    await expect(
      saveJoinCandidates(saved, { ...schema, database: "must-not-persist" }, acme.ownerId),
    ).rejects.toThrow(/changed/);
    await expect(
      saveJoinCandidates({ ...saved, projectId: acme.other.id }, schema, acme.ownerId),
    ).rejects.toThrow(/changed/);
    expect((await readDraft(acme.production.id, draftId))?.schema.truncated).toBe(true);
    expect(JSON.stringify(await readDraftLedger(acme.production.id, draftId))).not.toContain(
      "must-not-persist",
    );
    expect(await readDraftLedger(acme.other.id, draftId)).toEqual([]);
  });

  it("commits grain schema, immutable query proof and active ledger IDs atomically under revision CAS", async () => {
    const original = prepareProtocolDeploymentContract(contract("orders")).contract;
    const draftId = await insertWorkingCopy(acme.production, toPlainJson(original));
    const schema: import("@hypequery/onboard-engine/introspection").DiscoveredSchema = {
      database: "default",
      tables: [],
      truncated: false,
      grainChecks: [
        {
          id: "G3",
          table: "orders",
          status: "finding",
          checkedAt: "2026-10-24T00:00:00Z",
          scope: { kind: "recent-partition", partitionId: "202610", maxRows: 10000, maxKeys: 100 },
          summary: "Raw rows differ from resolved rows in the bounded cohort.",
          proof: {
            sql: "SELECT bounded_raw, bounded_final",
            result: { raw_rows: 4, resolved_rows: 2 },
          },
        },
      ],
    };
    const base = (await readDraft(acme.production.id, draftId))!.schema;
    await saveGrainCheckSchema(acme.production.id, draftId, 1, acme.ownerId, schema, base);
    const draft = await readDraft(acme.production.id, draftId);
    expect(draft?.revision).toBe(2);
    expect(draft?.schema.grainChecks).toEqual(schema.grainChecks);
    const entries = await readDraftLedger(acme.production.id, draftId);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      logicalKey: "grain:G3:orders",
      confidence: "medium",
      check: { id: "G3", outcome: "failed" },
      proof: {
        at: "2026-10-24T00:00:00Z",
        result: { raw_rows: 4, scope: { partitionId: "202610" } },
      },
    });
    const stale = {
      ...schema,
      grainChecks: [{ ...schema.grainChecks![0]!, summary: "must-not-persist" }],
    };
    await expect(
      saveGrainCheckSchema(acme.production.id, draftId, 1, acme.ownerId, stale, base),
    ).rejects.toThrow(/changed/);
    await expect(
      saveGrainCheckSchema(acme.other.id, draftId, 2, acme.ownerId, stale, schema),
    ).rejects.toThrow(/changed/);
    expect(await readDraftLedger(acme.other.id, draftId)).toEqual([]);
    expect(JSON.stringify(await readDraftLedger(acme.production.id, draftId))).not.toContain(
      "must-not-persist",
    );
    expect((await readDraft(acme.production.id, draftId))?.schema).toEqual(schema);
  });

  it("refuses a grain check that would drop a confirmation recorded while it ran", async () => {
    const env = acme.production;
    const original = prepareProtocolDeploymentContract(contract("orders")).contract;
    const draftId = await insertWorkingCopy(env, toPlainJson(original));
    const started = (await readDraft(env.id, draftId))!;
    const dataset = started.contract.datasets[0]!;
    const measure = dataset.measures[0]!;
    const confirmation = {
      dataset: dataset.name,
      measure: measure.name,
      checks: ["M2"],
      fingerprint: measureConfirmationFingerprint(
        started.contract,
        started.schema,
        dataset.name,
        measure.name,
      )!,
      userId: acme.ownerId,
      at: "2026-10-25T00:00:00Z",
    };
    // The confirmation lands without a revision bump while the check runs.
    await saveMeasureConfirmations(started, [confirmation]);
    await expect(
      saveGrainCheckSchema(
        env.id,
        draftId,
        started.revision,
        acme.ownerId,
        { ...started.schema, grainChecks: [] },
        started.schema,
      ),
    ).rejects.toThrow(/changed/);
    expect((await readDraft(env.id, draftId))?.schema.measureConfirmations).toEqual([confirmation]);
  });

  it("records measure confirmations with their ledger entry, guarded like proof", async () => {
    const env = acme.production;
    const original = prepareProtocolDeploymentContract(contract("orders")).contract;
    const draftId = await insertWorkingCopy(env, toPlainJson(original));
    const draft = (await readDraft(env.id, draftId))!;
    const dataset = draft.contract.datasets[0]!;
    const measure = dataset.measures[0]!;
    const confirmation = {
      dataset: dataset.name,
      measure: measure.name,
      checks: ["M2"],
      fingerprint: measureConfirmationFingerprint(
        draft.contract,
        draft.schema,
        dataset.name,
        measure.name,
      )!,
      userId: acme.ownerId,
      at: "2026-10-25T00:00:00Z",
    };
    await saveMeasureConfirmations(draft, [confirmation]);
    const saved = (await readDraft(env.id, draftId))!;
    expect(saved.revision).toBe(draft.revision);
    expect(saved.schema.measureConfirmations).toEqual([confirmation]);
    const entries = (await readDraftLedger(env.id, draftId)).filter((entry) =>
      entry.logicalKey.startsWith("confirmation:"),
    );
    expect(entries).toMatchObject([{ kind: "decision", status: "active" }]);
    expect(await readDraftLedger(acme.other.id, draftId)).toEqual([]);
    await expect(
      saveMeasureConfirmations({ ...saved, projectId: acme.other.id }, []),
    ).rejects.toThrow();
    // `draft` was read before the confirmation was stored, so its schema no longer matches.
    await expect(saveMeasureConfirmations(draft, [])).rejects.toThrow();
    expect((await readDraft(env.id, draftId))?.schema.measureConfirmations).toEqual([confirmation]);
  });

  it("atomically scopes verification proof to the exact draft and invalidates it after model edits", async () => {
    const env = acme.production;
    const original = prepareProtocolDeploymentContract(contract("orders")).contract;
    const firstDataset = original.datasets[0]!;
    const legacy = {
      ...original,
      datasets: [
        {
          ...firstDataset,
          endpoint: {
            access: { kind: "authenticated", roles: [], scopes: [] },
            tenant: { kind: "not-required" },
          },
        },
      ],
    } as typeof original;
    const draftId = await insertWorkingCopy(env, toPlainJson(legacy));
    const draft = (await readDraft(env.id, draftId))!;
    expect(draft.storedContract?.datasets[0]?.endpoint?.path).toBeUndefined();
    expect(draft.contract.datasets[0]?.endpoint?.path).toBe("/api/analytics/datasets/orders/query");
    const checks: MeasureCheck[] = ["M1", "M2"].map((id) => ({
      check: id as "M1" | "M2",
      dataset: "orders",
      measure: "count",
      applicable: true,
      outcome: "passed",
      reason: "Complete routes agree.",
      fingerprint: measureCheckFingerprint(draft.contract, draft.schema),
      proof: {
        sql: "SELECT private_proof",
        result: { value: "123.45" },
        at: "2026-10-24T00:00:00Z",
      },
    }));
    await saveMeasureChecks(draft, checks);
    expect((await readDraft(env.id, draftId))?.revision).toBe(draft.revision);
    expect((await readDraft(env.id, draftId))?.schema.measureChecks).toEqual(checks);
    const ledger = await readDraftLedger(env.id, draftId);
    expect(ledger.filter((entry) => entry.status === "active")).toHaveLength(2);
    expect(await readDraftLedger(acme.other.id, draftId)).toEqual([]);
    await expect(
      saveMeasureChecks({ ...draft, projectId: acme.other.id }, checks),
    ).rejects.toThrow();
    await expect(
      saveMeasureChecks(
        draft,
        checks.map((check) => ({ ...check, fingerprint: "wrong" })),
      ),
    ).rejects.toThrow();
    const changed = {
      ...original,
      datasets: original.datasets.map((dataset) => ({
        ...dataset,
        description: "Changed definition",
      })),
    };
    await saveDraftContract(env.id, changed, acme.ownerId, draftId, draft.revision);
    await expect(saveMeasureChecks(draft, checks)).rejects.toThrow();
    // The edit recomputes the active entry ids: the proof is now recorded as stale.
    const afterEdit = await readDraftLedger(env.id, draftId);
    expect(afterEdit.filter((entry) => entry.status === "stale")).toHaveLength(2);
    expect(afterEdit.every((entry) => entry.status !== "active")).toBe(true);
    expect((await readDraft(env.id, draftId))?.schema.measureChecks).toEqual(checks);
  });

  it("stores uncapped onboarding decisions atomically with contract changes and a revision CAS", async () => {
    const env = acme.production;
    const original = prepareProtocolDeploymentContract(contract("orders")).contract;
    const draftId = await insertWorkingCopy(env, toPlainJson(original));
    const resolutions: OnboardingResolution[] = Array.from({ length: 70 }, (_, index) => ({
      issueId: `issue:${index}`,
      fingerprint: "proof",
      table: "orders",
      kind: "decision",
      answer: "approve",
      claim: `Decision ${index}`,
      hold: true,
      userId: acme.ownerId,
      recordedAt: "2026-10-23T00:00:00Z",
    }));
    await saveOnboardingAnswers(env.id, draftId, 1, acme.ownerId, original, resolutions);
    expect((await readDraft(env.id, draftId))?.onboardingResolutions).toMatchObject(resolutions);
    const evidence = await readDraftLedger(env.id, draftId);
    expect(evidence).toHaveLength(70);
    expect(await readDraftLedger(acme.other.id, draftId)).toEqual([]);
    await expect(
      saveOnboardingAnswers(env.id, draftId, 0, acme.ownerId, original, [
        ...resolutions,
        { ...resolutions[0]!, issueId: "must-not-persist" },
      ]),
    ).rejects.toThrow();
    expect(await readDraftLedger(env.id, draftId)).toHaveLength(70);
    const outcomes = await Promise.allSettled([
      saveOnboardingAnswers(env.id, draftId, 2, acme.ownerId, original, [
        ...resolutions,
        { ...resolutions[0]!, issueId: "last" },
      ]),
      saveDraftContract(env.id, original, acme.ownerId, draftId, 2),
    ]);
    expect(outcomes.filter((outcome) => outcome.status === "fulfilled")).toHaveLength(1);
    expect(outcomes.filter((outcome) => outcome.status === "rejected")).toHaveLength(1);
    expect((await readDraft(env.id, draftId))?.revision).toBe(3);
    await expect(
      saveOnboardingAnswers(acme.other.id, draftId, 3, acme.ownerId, original, []),
    ).rejects.toThrow();
    await db
      .update(semanticDrafts)
      .set({ archivedAt: new Date() })
      .where(eq(semanticDrafts.deploymentDraftId, draftId));
    await expect(
      saveOnboardingAnswers(env.id, draftId, 3, acme.ownerId, original, []),
    ).rejects.toThrow();
  });

  it("refuses activation when an onboarding answer races the checked working revision", async () => {
    const env = acme.production;
    const prepared = release(env.target, "chat");
    await saveDraft(env.id, prepared, "race");
    const named = (await draftByName("race"))!;
    const original = prepareProtocolDeploymentContract(contract("chat")).contract;
    await db.insert(semanticDrafts).values({
      projectId: env.id,
      deploymentDraftId: named.id,
      createdByUserId: acme.ownerId,
      updatedByUserId: acme.ownerId,
      contract: toPlainJson(original),
      schema: { database: "default", tables: [], truncated: false },
    });
    const decision: OnboardingResolution = {
      issueId: "original",
      fingerprint: "evidence",
      table: "chat",
      kind: "assumption",
      answer: "later",
      claim: "Unverified business definition",
      hold: true,
      userId: acme.ownerId,
      recordedAt: "2026-10-23T00:00:00Z",
    };
    await saveOnboardingAnswers(env.id, named.id, 1, acme.ownerId, original, [decision]);
    const refused = await withDraftPromotion(
      {
        draftId: named.id,
        baseRevision: null,
        expectedWorkingRevision: 1,
        readLedgerStatus: readDraftLedgerStatus,
      },
      () =>
        postgresDeploymentActivationRegistry.activate({
          target: env.target,
          releaseIdentity: named.latestReleaseIdentity!,
          expectedRevision: null,
        }),
    );
    expect(refused.status).toBe("conflict");
    expect(await currentRevision(env.target)).toBeNull();
    const published = await withDraftPromotion(
      {
        draftId: named.id,
        baseRevision: null,
        expectedWorkingRevision: 2,
        readLedgerStatus: readDraftLedgerStatus,
      },
      () =>
        postgresDeploymentActivationRegistry.activate({
          target: env.target,
          releaseIdentity: named.latestReleaseIdentity!,
          expectedRevision: null,
        }),
    );
    expect(published.status).toBe("activated");
    const liveRevision = await currentRevision(env.target);
    const frozen = await readPublishedLedger(env.id, named.latestReleaseIdentity!);
    expect(frozen).toHaveLength(1);
    expect(frozen[0]?.claim).toBe("Unverified business definition");
    await saveOnboardingAnswers(env.id, named.id, 2, acme.ownerId, original, [
      { ...decision, issueId: "unpublished", claim: "Unpublished assumption" },
    ]);
    expect(await readPublishedLedger(env.id, named.latestReleaseIdentity!)).toEqual(frozen);
    expect(await readPublishedLedger(acme.other.id, named.latestReleaseIdentity!)).toEqual([]);
    const alreadyLive = await withDraftPromotion(
      {
        draftId: named.id,
        baseRevision: liveRevision,
        expectedWorkingRevision: 2,
        readLedgerStatus: readDraftLedgerStatus,
      },
      () =>
        postgresDeploymentActivationRegistry.activate({
          target: env.target,
          releaseIdentity: named.latestReleaseIdentity!,
          expectedRevision: liveRevision,
        }),
    );
    expect(alreadyLive.status).toBe("conflict");
  });

  it("retains the full held draft and rejects evidence changes at the same revision in both activation paths", async () => {
    const env = acme.production;
    const subset = prepareProtocolDeploymentContract(contract("chat")).contract;
    const first = subset.datasets[0]!;
    const full = prepareProtocolDeploymentContract({
      ...subset,
      datasets: [
        { ...first, measures: [...first.measures, { ...first.measures[0]!, name: "held" }] },
      ],
    }).contract;
    const prepared = buildChatBundle(subset, env.target);
    await saveDraft(env.id, prepared, "partial-proof-race");
    const named = (await draftByName("partial-proof-race"))!;
    await db.insert(semanticDrafts).values({
      projectId: env.id,
      deploymentDraftId: named.id,
      createdByUserId: acme.ownerId,
      updatedByUserId: acme.ownerId,
      contract: toPlainJson(full),
      schema: { database: "default", tables: [], truncated: false },
    });
    const initial = (await readDraft(env.id, named.id))!;
    const proofAt = "2026-10-24T00:00:00Z";
    const checks: MeasureCheck[] = full.datasets[0]!.measures.flatMap((measure) =>
      (["M1", "M2"] as const).map((check) => ({
        check,
        dataset: String(first.name),
        measure: String(measure.name),
        applicable: true,
        outcome: measure.name === "held" ? ("skipped" as const) : ("passed" as const),
        reason: "Scoped fixture proof",
        fingerprint: measureCheckFingerprint(full, initial.schema),
        proof:
          measure.name === "held"
            ? null
            : { sql: "SELECT proof", result: { value: "2" }, at: proofAt },
      })),
    );
    await saveMeasureChecks(initial, checks);
    const reviewed = (await readDraft(env.id, named.id))!;
    const failed = checks.map((check) => ({ ...check, outcome: "failed" as const }));
    await saveMeasureChecks(reviewed, failed);
    const activate = (schema: typeof initial.schema, baseRevision: string | null) =>
      withDraftPromotion(
        {
          draftId: named.id,
          baseRevision,
          expectedWorkingRevision: initial.revision,
          expectedWorkingSchema: schema,
          readLedgerStatus: readDraftLedgerStatus,
        },
        () =>
          postgresDeploymentActivationRegistry.activate({
            target: env.target,
            releaseIdentity: prepared.releaseIdentity,
            expectedRevision: baseRevision,
          }),
      );
    expect((await readDraft(env.id, named.id))?.revision).toBe(initial.revision);
    expect((await activate(reviewed.schema, null)).status).toBe("conflict");
    expect(await currentRevision(env.target)).toBeNull();
    await saveMeasureChecks((await readDraft(env.id, named.id))!, checks);
    const passing = (await readDraft(env.id, named.id))!;
    expect((await activate(passing.schema, null)).status).toBe("activated");
    const liveRevision = await currentRevision(env.target);
    const retained = (await readDraft(env.id, named.id))!;
    expect(retained.contract.datasets[0]?.measures).toHaveLength(2);
    expect(retained.archived).toBe(false);
    expect((await draftByName("partial-proof-race"))?.baseRevision).toBe(liveRevision);
    const frozen = await readPublishedLedger(env.id, prepared.releaseIdentity);
    expect(frozen).toHaveLength(2);
    expect(
      frozen.every((entry) => entry.appliesTo.measures.every((name) => !name.endsWith(".held"))),
    ).toBe(true);
    await saveMeasureChecks(retained, failed);
    expect((await activate(passing.schema, liveRevision)).status).toBe("conflict");
    expect((await readDraft(env.id, named.id))?.archived).toBe(false);
    expect(await readPublishedLedger(env.id, prepared.releaseIdentity)).toEqual(frozen);
  });

  it("publishes a ledger entry the draft reads as stale as stale, not as its stored active row", async () => {
    const env = acme.production;
    const model = prepareProtocolDeploymentContract(contract("frozen")).contract;
    const prepared = buildChatBundle(model, env.target);
    await saveDraft(env.id, prepared, "frozen-ledger");
    const named = (await draftByName("frozen-ledger"))!;
    await db.insert(semanticDrafts).values({
      projectId: env.id,
      deploymentDraftId: named.id,
      createdByUserId: acme.ownerId,
      updatedByUserId: acme.ownerId,
      contract: toPlainJson(model),
      schema: { database: "default", tables: [], truncated: false },
    });
    const initial = (await readDraft(env.id, named.id))!;
    const dataset = model.datasets[0]!;
    await saveMeasureChecks(initial, [
      {
        check: "M1",
        dataset: String(dataset.name),
        measure: String(dataset.measures[0]!.name),
        applicable: true,
        outcome: "passed",
        reason: "Scoped fixture proof",
        fingerprint: measureCheckFingerprint(model, initial.schema),
        proof: { sql: "SELECT proof", result: { value: "2" }, at: "2026-10-24T00:00:00Z" },
      },
    ]);
    // An edit that left the stored entry ids in place (as contract saves once did).
    await db
      .update(semanticDrafts)
      .set({
        contract: toPlainJson({
          ...model,
          datasets: model.datasets.map((item) => ({ ...item, description: "Edited" })),
        }),
      })
      .where(eq(semanticDrafts.deploymentDraftId, named.id));
    const draftLedger = await readDraftLedger(env.id, named.id);
    expect(draftLedger.map((entry) => entry.status)).toEqual(["stale"]);
    const published = await withDraftPromotion(
      {
        draftId: named.id,
        baseRevision: null,
        expectedWorkingRevision: initial.revision,
        readLedgerStatus: readDraftLedgerStatus,
      },
      () =>
        postgresDeploymentActivationRegistry.activate({
          target: env.target,
          releaseIdentity: prepared.releaseIdentity,
          expectedRevision: null,
        }),
    );
    expect(published.status).toBe("activated");
    const frozen = await readPublishedLedger(env.id, prepared.releaseIdentity);
    expect(frozen).toEqual(draftLedger);
  });
});

describe("ownership follows the live release (decision 0020 §5)", () => {
  it("lets code deploy to a sibling project without asking, while an app model is live in another", async () => {
    await saveDraft(
      acme.production.id,
      buildChatBundle(
        prepareProtocolDeploymentContract(contract("cloud_orders")).contract,
        acme.production.target,
      ),
      "cloud",
    );
    expect((await promote("cloud", null)).status).toBe("activated");

    // The sibling project has no live app model, so no takeover is needed.
    await expect(deployAsCli(release(acme.staging.target, "code_orders"), false)).resolves.toBe(
      "accepted",
    );
    expect(await projectOwner(acme.staging.target)).toBe("code");
    expect(await projectOwner(acme.production.target)).toBe("chat");
    expect(await currentRevision(acme.production.target)).not.toBeNull();
  });

  it("publishes an app release in a sibling project while code owns another", async () => {
    await expect(deployAsCli(release(acme.production.target, "code_orders"), false)).resolves.toBe(
      "accepted",
    );
    expect(await projectOwner(acme.production.target)).toBe("code");
    await saveDraft(
      acme.staging.id,
      buildChatBundle(
        prepareProtocolDeploymentContract(contract("cloud_orders")).contract,
        acme.staging.target,
      ),
      "staging-cloud",
    );
    const draft = (await draftByName("staging-cloud"))!;
    const result = await withDraftPromotion(
      {
        draftId: draft.id,
        baseRevision: draft.baseRevision,
        readLedgerStatus: readDraftLedgerStatus,
      },
      () =>
        postgresDeploymentActivationRegistry.activate({
          target: acme.staging.target,
          releaseIdentity: draft.latestReleaseIdentity!,
          expectedRevision: null,
        }),
    );
    expect(result.status).toBe("activated");
    expect(await projectOwner(acme.staging.target)).toBe("chat");
    expect(await projectOwner(acme.production.target)).toBe("code");
  });

  it("asks before code replaces a live app model, then makes the project code-owned", async () => {
    const env = acme.production;
    await saveDraft(
      env.id,
      buildChatBundle(
        prepareProtocolDeploymentContract(contract("cloud_orders")).contract,
        env.target,
      ),
      "cloud",
    );
    expect((await promote("cloud", null)).status).toBe("activated");
    expect(await projectOwner(env.target)).toBe("chat");

    // A CLI that predates the option is told to update; a current one, to confirm.
    await expect(deployFromCli(release(env.target, "code_orders"))).rejects.toThrow(
      "Update the hypequery CLI",
    );
    await expect(deployAsCli(release(env.target, "code_orders"), false)).rejects.toThrow(
      "--take-ownership",
    );
    expect(await projectOwner(env.target)).toBe("chat");

    await expect(deployAsCli(release(env.target, "code_orders"), true)).resolves.toBe("accepted");
    expect(await projectOwner(env.target)).toBe("code");
    const audited = await db.execute(sql`
      SELECT metadata_json->>'previousOwner' AS previous FROM audit_event
      WHERE project_id = ${env.id}
        AND action = 'release.published' ORDER BY created_at DESC LIMIT 1
    `);
    expect((audited.rows[0] as { previous: string }).previous).toBe("chat");
  });

  it("returns the project to the app when it rolls back to an app version, and never lets a stale the app's draft take over", async () => {
    const env = acme.production;
    await saveDraft(
      env.id,
      buildChatBundle(prepareProtocolDeploymentContract(contract("cloud_v1")).contract, env.target),
      "first",
    );
    expect((await promote("first", null)).status).toBe("activated");
    await saveDraft(
      env.id,
      buildChatBundle(prepareProtocolDeploymentContract(contract("cloud_v2")).contract, env.target),
      "second",
    );
    await deployAsCli(release(env.target, "code_v2"), true);
    expect(await projectOwner(env.target)).toBe("code");

    // An app draft saved before the takeover can't publish over the code model.
    const stale = await draftByName("second");
    await db
      .update(deploymentDrafts)
      .set({ baseRevision: await currentRevision(env.target) })
      .where(eq(deploymentDrafts.id, stale!.id));
    expect((await promote("second", await currentRevision(env.target))).status).toBe("conflict");
    expect(await projectOwner(env.target)).toBe("code");

    // Rolling back to v1, which was built in the app, makes it app-owned again.
    const cloudRelease = (await draftByName("first"))!.latestReleaseIdentity!;
    const expectedRevision = await currentRevision(env.target);
    const rolledBack = await withVersionActivation(
      { userId: acme.ownerId, rollbackVersion: 1 },
      () =>
        postgresDeploymentActivationRegistry.activate({
          target: env.target,
          releaseIdentity: cloudRelease,
          expectedRevision,
        }),
    );
    expect(rolledBack.status).toBe("activated");
    expect(await projectOwner(env.target)).toBe("chat");
  });
});

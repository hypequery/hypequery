import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  prepareProtocolBusinessContext,
  prepareProtocolDeploymentBundleManifest,
  prepareProtocolDeploymentContract,
  prepareProtocolDeploymentReleaseEnvelope,
} from "@hypequery/protocol";
import { and, eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/clickhouse/connection-store", () => ({
  getStoredClickHouseConnection: async () => ({
    host: "https://clickhouse.example.com",
    database: "default",
    username: "reader",
    password: "not-used",
  }),
}));
vi.mock("@hypequery/onboard-engine/introspection", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@hypequery/onboard-engine/introspection")>()),
  discoverSchema: async () => ({ database: "default", tables: [], truncated: false }),
}));

import { db } from "@/db";
import {
  deploymentActivations,
  deploymentBundleFiles,
  deploymentReleases,
  projects,
} from "@/db/schema";
import { readActiveDeploymentContract } from "@/lib/control-plane/active-contract";
import {
  readDraftDeploymentContract,
  storeDraftRelease,
  withDraftPromotion,
} from "@/lib/control-plane/drafts";
import {
  postgresDeploymentActivationRegistry,
  postgresDeploymentSubmissionStore,
  readVerifiedStoredDeploymentRelease,
} from "@/lib/control-plane/postgres";
import type { ProvisionedDeploymentTarget } from "@/lib/projects/provisioning";
import { readDraftLedgerStatus } from "@/lib/semantic-draft/evidence/ledger-store";
import {
  businessProfileToProtocolContext,
  protocolContextToBusinessProfile,
} from "@/lib/semantic-draft/draft/business-context";
import {
  createWorkingDraft,
  readDraft,
  saveBusinessProfile,
} from "@/lib/semantic-draft/draft/store";
import { buildChatBundle } from "@/lib/semantic-draft/publish/publish";
import {
  contract,
  purgeIsolationRows,
  seedOrganisation,
  type SeededOrganisation,
  type SeededProject,
} from "./fixtures";

/**
 * Version 2 deployment bundles (Core #957): a code deploy publishes reviewed
 * business context beside the contract. The app must store the file with the
 * release, keep verifying the stored release, and serve the context with the
 * active contract — against a real migrated Postgres.
 */

let acme: SeededOrganisation;
let bundleDirectory: string;
// Bundles are content-addressed and outlive a run's purge; a fresh table name
// gives each run its own bundle identity.
const TABLE = `orders_with_context_${randomUUID().slice(0, 8)}`;

const BUSINESS_CONTEXT = {
  kind: "hypequery-business-context",
  version: 1,
  summary: "Acme sells refurbished laptops to schools.",
  kpis: [{ name: "Net revenue", definition: "Order revenue after refunds." }],
  glossary: [{ term: "Order", meaning: "A paid checkout." }],
} as const;

beforeAll(async () => {
  await purgeIsolationRows();
  acme = await seedOrganisation("acme");
  // The fixtures' activations are placeholders; start with nothing live.
  const ids = [acme.production.id, acme.staging.id];
  await db.update(projects).set({ currentRevision: null }).where(inArray(projects.id, ids));
  await db.delete(deploymentActivations).where(inArray(deploymentActivations.projectId, ids));
  await db.delete(deploymentReleases).where(inArray(deploymentReleases.projectId, ids));
  bundleDirectory = await mkdtemp(path.join(tmpdir(), "hq-business-context-"));
});

afterAll(async () => {
  await purgeIsolationRows();
  await rm(bundleDirectory, { recursive: true, force: true });
});

function sha256(bytes: Uint8Array) {
  return createHash("sha256").update(bytes).digest("hex");
}

/** A version 2 bundle, laid out as `hypequery deployment:build` writes it. */
function release(target: SeededProject["target"], table: string) {
  const prepared = prepareProtocolDeploymentContract(contract(table));
  const deploymentBytes = Buffer.from(`${prepared.canonical}\n`);
  const context = prepareProtocolBusinessContext(BUSINESS_CONTEXT);
  const contextBytes = Buffer.from(`${context.canonical}\n`);
  const manifest = prepareProtocolDeploymentBundleManifest({
    kind: "hypequery-deployment-bundle",
    version: 2,
    deployment: {
      path: "deployment.json",
      sha256: sha256(deploymentBytes),
      byteLength: deploymentBytes.byteLength,
      identity: prepared.identity,
    },
    businessContext: {
      path: "business-context.json",
      identity: context.identity,
      sha256: sha256(contextBytes),
      byteLength: contextBytes.byteLength,
    },
    artifacts: [],
  });
  const envelope = prepareProtocolDeploymentReleaseEnvelope({
    kind: "hypequery-deployment-release",
    version: 1,
    bundleIdentity: manifest.identity,
    target,
  });
  return {
    deploymentBytes,
    contextBytes,
    releaseIdentity: envelope.identity,
    releaseCanonical: envelope.canonical,
    release: envelope.release,
    bundle: {
      identity: manifest.identity,
      manifest: manifest.manifest,
      contract: prepared.contract,
      businessContext: context.context,
    },
  };
}

async function submit(userId: string, prepared: ReturnType<typeof release>) {
  const directory = await mkdtemp(path.join(bundleDirectory, "bundle-"));
  await writeFile(path.join(directory, "deployment.json"), prepared.deploymentBytes);
  await writeFile(path.join(directory, "business-context.json"), prepared.contextBytes);
  return postgresDeploymentSubmissionStore.accept({
    principal: { kind: "session", userId },
    release: prepared.release,
    releaseCanonical: prepared.releaseCanonical,
    releaseIdentity: prepared.releaseIdentity,
    bundle: { ...prepared.bundle, directory },
  });
}

describe("version 2 bundles with business context", () => {
  it("are stored, verified and served with the active contract", async () => {
    const project = acme.production;
    const prepared = release(project.target, TABLE);

    await expect(submit(acme.ownerId, prepared)).resolves.toBe("accepted");

    const stored = await readVerifiedStoredDeploymentRelease(prepared.releaseIdentity);
    expect(stored?.bundle.files.map((file) => file.path).sort()).toEqual([
      "bundle.json",
      "business-context.json",
      "deployment.json",
    ]);

    const active = await readActiveDeploymentContract(project.target);
    expect(active?.releaseIdentity).toBe(prepared.releaseIdentity);
    expect(active?.businessContext).toEqual(BUSINESS_CONTEXT);
  });

  it("no longer verify once the stored context is altered", async () => {
    const prepared = release(acme.production.target, TABLE);
    const altered = Buffer.from(
      `${prepareProtocolBusinessContext({ ...BUSINESS_CONTEXT, summary: "Altered." }).canonical}\n`,
    ).toString("base64");
    await db
      .update(deploymentBundleFiles)
      .set({ contentsBase64: altered })
      .where(
        and(
          eq(deploymentBundleFiles.bundleIdentity, prepared.bundle.identity),
          eq(deploymentBundleFiles.path, "business-context.json"),
        ),
      );

    // A fresh read (the verified-release reader is per-request cached).
    await expect(
      readVerifiedStoredDeploymentRelease(prepared.releaseIdentity),
    ).resolves.toBeUndefined();
  });
});

/**
 * An app publish carries the draft's business profile the same way, so
 * Production chat, MCP notes and new drafts read what was published rather
 * than whatever a draft holds now.
 */
describe("business context published from the app", () => {
  const PUBLISHED = {
    summary: "Acme sells refurbished laptops to schools.",
    glossary: [{ term: "Active school", meaning: "Ordered in the last term." }],
  };
  const UNPUBLISHED = { summary: "An edit nobody has published." };

  it("is stored with the release, served live, and where new drafts start", async () => {
    const project = acme.staging;
    const target = { project: { id: project.id }, target: project.target };
    const working = await createWorkingDraft(target as ProvisionedDeploymentTarget, acme.ownerId);
    await saveBusinessProfile(
      project.id,
      PUBLISHED,
      acme.ownerId,
      working.deploymentDraftId,
      working.revision,
    );
    // Nothing published yet: another draft's profile is never copied (no fallback).
    const before = await createWorkingDraft(target as ProvisionedDeploymentTarget, acme.ownerId, {
      name: "before-publish",
    });
    expect(before.businessProfile).toEqual({});
    const bundle = buildChatBundle(
      prepareProtocolDeploymentContract(contract(`${TABLE}_cloud`)).contract,
      project.target,
      PUBLISHED,
    );
    await storeDraftRelease({
      ...bundle,
      access: { projectId: project.id, organizationId: acme.organizationId },
      principal: { kind: "session", userId: acme.ownerId },
      source: "chat",
      draftId: working.deploymentDraftId,
      draftName: working.name,
    });
    const activated = await withDraftPromotion(
      {
        draftId: working.deploymentDraftId,
        baseRevision: null,
        readLedgerStatus: readDraftLedgerStatus,
      },
      () =>
        postgresDeploymentActivationRegistry.activate({
          target: project.target,
          releaseIdentity: bundle.releaseIdentity,
          expectedRevision: null,
        }),
    );
    expect(activated.status).toBe("activated");

    const stored = await readVerifiedStoredDeploymentRelease(bundle.releaseIdentity);
    expect(stored?.bundle.files.map((file) => file.path).sort()).toEqual([
      "bundle.json",
      "business-context.json",
      "deployment.json",
    ]);
    const expected = businessProfileToProtocolContext(PUBLISHED);
    expect((await readActiveDeploymentContract(project.target))?.businessContext).toEqual(expected);
    const saved = await readDraftDeploymentContract(
      project.target.project,
      working.deploymentDraftId,
    );
    expect(saved?.businessContext).toEqual(expected);
    expect(protocolContextToBusinessProfile(saved?.businessContext)).toEqual(PUBLISHED);

    // The latest draft profile is now an unpublished edit; a new draft still
    // starts from the release.
    const current = await readDraft(project.id, working.deploymentDraftId);
    expect(current?.archived).toBe(false);
    await saveBusinessProfile(
      project.id,
      UNPUBLISHED,
      acme.ownerId,
      working.deploymentDraftId,
      current!.revision,
    );
    const next = await createWorkingDraft(target as ProvisionedDeploymentTarget, acme.ownerId, {
      name: "after-publish",
    });
    expect(next.businessProfile).toEqual(PUBLISHED);
  });
});

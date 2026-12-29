import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  prepareProtocolDeploymentBundleManifest,
  prepareProtocolDeploymentContract,
  prepareProtocolDeploymentReleaseEnvelope,
} from "@hypequery/protocol";
import { eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const caller = vi.hoisted(() => ({ organizationId: "", role: "owner", userId: "owner" }));
vi.mock("@/lib/http/same-origin", () => ({ isSameOriginRequest: () => true }));
vi.mock("@/lib/organizations/request-context", () => ({
  getOrganizationRequestContext: async () => ({
    organization: { id: caller.organizationId },
    membership: { role: caller.role },
    session: { user: { id: caller.userId } },
  }),
}));

import { DELETE, PATCH } from "@/app/api/drafts/[draftId]/route";
import { db } from "@/db";
import {
  deploymentActivations,
  deploymentDrafts,
  deploymentOperations,
  deploymentReleases,
  projects,
} from "@/db/schema";
import { withDraftSubmission, readDraftDeploymentContract } from "@/lib/control-plane/drafts";
import { postgresDeploymentSubmissionStore } from "@/lib/control-plane/postgres";
import { listProjectDrafts } from "@/lib/deployments/drafts";
import { getDatasetInventory } from "@/lib/datasets/overview";
import { getDeploymentOverview, hasDeploymentRelease } from "@/lib/deployments/overview";
import {
  contract,
  purgeIsolationRows,
  seedOrganisation,
  type SeededOrganisation,
  type SeededProject,
} from "./fixtures";

/**
 * Draft saves against a real migrated Postgres: a draft stores an immutable
 * release without activating it, and that release stays out of production views.
 */

let acme: SeededOrganisation;
let globex: SeededOrganisation;
let bundleDirectory: string;

beforeAll(async () => {
  await purgeIsolationRows();
  acme = await seedOrganisation("acme");
  globex = await seedOrganisation("globex");
  // The fixtures' activations are placeholders; start with nothing live.
  const ids = [acme.production.id, acme.staging.id, globex.production.id];
  await db.update(projects).set({ currentRevision: null }).where(inArray(projects.id, ids));
  await db.delete(deploymentActivations).where(inArray(deploymentActivations.projectId, ids));
  await db.delete(deploymentReleases).where(inArray(deploymentReleases.projectId, ids));
  bundleDirectory = await mkdtemp(path.join(tmpdir(), "hq-draft-submission-"));
});

afterAll(async () => {
  await purgeIsolationRows();
  await rm(bundleDirectory, { recursive: true, force: true });
});

function sha256(bytes: Uint8Array) {
  return createHash("sha256").update(bytes).digest("hex");
}

function release(target: SeededProject["target"], table: string) {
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
  };
}

async function submit(
  userId: string,
  prepared: ReturnType<typeof release>,
  draft?: { name: string },
) {
  const directory = await mkdtemp(path.join(bundleDirectory, "bundle-"));
  await writeFile(path.join(directory, "deployment.json"), prepared.deploymentBytes);
  const accept = () =>
    postgresDeploymentSubmissionStore.accept({
      principal: { kind: "session", userId },
      release: prepared.release,
      releaseCanonical: prepared.releaseCanonical,
      releaseIdentity: prepared.releaseIdentity,
      bundle: { ...prepared.bundle, directory },
    });
  return draft ? withDraftSubmission(draft, accept) : accept();
}

describe("draft saves", () => {
  it("store a hidden release, create the draft, and leave the project untouched", async () => {
    const env = acme.staging;
    const first = release(env.target, "draft_orders_v1");
    const submission: { name: string; result?: { draftId: string; project: string } } = {
      name: "checkout-v2",
    };

    await expect(submit(acme.ownerId, first, submission)).resolves.toBe("accepted");

    const draftId = submission.result?.draftId as string;
    const project = await db
      .select({ currentRevision: projects.currentRevision })
      .from(projects)
      .where(eq(projects.id, env.id));
    expect(project[0]?.currentRevision).toBeNull();
    expect(
      await db
        .select()
        .from(deploymentActivations)
        .where(eq(deploymentActivations.projectId, env.id)),
    ).toEqual([]);
    expect(
      await db
        .select()
        .from(deploymentOperations)
        .where(eq(deploymentOperations.projectId, env.id)),
    ).toEqual([]);
    const stored = await db
      .select({ draftId: deploymentReleases.draftId, source: deploymentReleases.source })
      .from(deploymentReleases)
      .where(eq(deploymentReleases.identity, first.releaseIdentity));
    expect(stored[0]).toEqual({ draftId, source: "code" });

    // Hidden from deployment production views, but inspectable in the Data Model table.
    expect(await hasDeploymentRelease(env.id)).toBe(false);
    expect(
      (await getDeploymentOverview(env.id, env.target, { userId: acme.ownerId })).releases,
    ).toEqual([]);
    const inventory = await getDatasetInventory(env.id, env.target, first.releaseIdentity);
    expect(inventory.releases).toHaveLength(1);
    expect(inventory.requestedReleaseNotFound).toBe(false);
    expect(inventory.viewing).toMatchObject({
      releaseIdentity: first.releaseIdentity,
      isLive: false,
      draft: { id: draftId },
    });
    const foreignInventory = await getDatasetInventory(
      globex.production.id,
      globex.production.target,
      first.releaseIdentity,
    );
    expect(foreignInventory.releases).toEqual([]);
    expect(foreignInventory.requestedReleaseNotFound).toBe(true);

    const served = await readDraftDeploymentContract(env.target.project, draftId);
    expect(served).toMatchObject({
      releaseIdentity: first.releaseIdentity,
      activationRevision: first.releaseIdentity,
      draftName: "checkout-v2",
      source: "code",
      target: env.target,
      projectId: env.id,
    });
    // A sibling project, another organisation's project and a malformed id resolve to nothing.
    for (const elsewhere of [acme.production, globex.production])
      expect(await readDraftDeploymentContract(elsewhere.protocolName, draftId)).toBe(undefined);
    expect(await readDraftDeploymentContract(env.target.project, "not-a-uuid")).toBe(undefined);

    // A second save under the same name moves the same draft.
    const second = release(env.target, "draft_orders_v2");
    const again: { name: string; result?: { draftId: string; project: string } } = {
      name: "checkout-v2",
    };
    await submit(acme.ownerId, second, again);
    expect(again.result?.draftId).toBe(draftId);
    const rows = await db.select().from(deploymentDrafts).where(eq(deploymentDrafts.id, draftId));
    expect(rows[0]?.latestReleaseIdentity).toBe(second.releaseIdentity);
  });

  it("refuse a name owned by the chat, and keep each project's names its own", async () => {
    const env = acme.staging;
    const draft = release(env.target, "draft_orders_chat");
    // A draft authored in the chat: flip the source of a saved draft.
    await submit(acme.ownerId, draft, { name: "from-chat" });
    await db
      .update(deploymentDrafts)
      .set({ source: "chat" })
      .where(eq(deploymentDrafts.name, "from-chat"));

    const next = release(env.target, "draft_orders_chat_2");
    await expect(submit(acme.ownerId, next, { name: "from-chat" })).rejects.toMatchObject({
      code: "HQ_INTAKE_CONFLICT",
    });
    expect(
      await db
        .select()
        .from(deploymentReleases)
        .where(eq(deploymentReleases.identity, next.releaseIdentity)),
    ).toEqual([]);

    // A sibling project's draft of the same name is a different draft.
    const here: { name: string; result?: { draftId: string; project: string } } = {
      name: "project-bound",
    };
    const sibling: { name: string; result?: { draftId: string; project: string } } = {
      name: "project-bound",
    };
    await submit(acme.ownerId, release(env.target, "draft_orders_project"), here);
    await submit(acme.ownerId, release(acme.other.target, "draft_orders_project2"), sibling);
    expect(here.result?.draftId).toBeDefined();
    expect(sibling.result?.draftId).toBeDefined();
    expect(sibling.result?.draftId).not.toBe(here.result?.draftId);
    expect(
      await readDraftDeploymentContract(acme.other.protocolName, here.result?.draftId as string),
    ).toBeUndefined();
  });

  it("show up in the release list once a plain deploy activates the same release", async () => {
    const env = acme.production;
    const prepared = release(env.target, "draft_orders_promoted");
    await submit(acme.ownerId, prepared, { name: "ships-soon" });
    expect(await hasDeploymentRelease(env.id)).toBe(false);

    await expect(submit(acme.ownerId, prepared)).resolves.toBe("already-exists");

    const overview = await getDeploymentOverview(env.id, env.target, { userId: acme.ownerId });
    expect(overview.releases.map((entry) => entry.releaseIdentity)).toEqual([
      prepared.releaseIdentity,
    ]);
    expect(overview.releases[0]?.source).toBe("code");
    expect(overview.current?.releaseIdentity).toBe(prepared.releaseIdentity);
  });
});

describe("draft rename and delete", () => {
  it("keep the id on rename, and a delete leaves nothing to serve", async () => {
    const env = acme.staging;
    const saved: { name: string; result?: { draftId: string; project: string } } = {
      name: "to-rename",
    };
    await submit(acme.ownerId, release(env.target, "draft_orders_rename"), saved);
    const draftId = saved.result?.draftId as string;
    caller.organizationId = acme.organizationId;
    const params = { params: Promise.resolve({ draftId }) };
    const call = (method: string, body?: unknown) =>
      new Request(`https://cloud.hypequery.com/api/drafts/${draftId}`, {
        method,
        headers: { "Content-Type": "application/json" },
        body: body ? JSON.stringify(body) : undefined,
      });

    const project = (
      await db
        .select({ id: projects.id })
        .from(projects)
        .where(eq(projects.protocolName, env.target.project))
    )[0];
    expect(
      (await listProjectDrafts(project?.id as string)).find((draft) => draft.id === draftId),
    ).toMatchObject({ name: "to-rename", status: "ready", wasActive: false });

    expect((await PATCH(call("PATCH", { name: "renamed" }), params)).status).toBe(200);
    expect((await readDraftDeploymentContract(env.target.project, draftId))?.draftName).toBe(
      "renamed",
    );

    // A second draft cannot take the new name.
    const other: { name: string; result?: { draftId: string; project: string } } = {
      name: "other-draft",
    };
    await submit(acme.ownerId, release(env.target, "draft_orders_other"), other);
    const clash = await PATCH(
      new Request("https://cloud.hypequery.com/api/drafts/x", {
        method: "PATCH",
        body: JSON.stringify({ name: "renamed" }),
      }),
      { params: Promise.resolve({ draftId: other.result?.draftId as string }) },
    );
    expect(clash.status).toBe(409);

    // Developers can publish and rename, but only delete drafts they created.
    caller.role = "member";
    caller.userId = globex.ownerId;
    expect((await DELETE(call("DELETE"), params)).status).toBe(404);
    expect(await readDraftDeploymentContract(env.target.project, draftId)).toBeDefined();
    caller.userId = acme.ownerId;
    expect((await PATCH(call("PATCH", { name: "renamed-by-developer" }), params)).status).toBe(200);
    caller.role = "owner";

    // Another organisation cannot delete it.
    caller.organizationId = globex.organizationId;
    expect((await DELETE(call("DELETE"), params)).status).toBe(404);
    caller.organizationId = acme.organizationId;
    caller.role = "member";
    caller.userId = acme.ownerId;
    expect((await DELETE(call("DELETE"), params)).status).toBe(200);
    expect(await readDraftDeploymentContract(env.target.project, draftId)).toBeUndefined();
  });
});

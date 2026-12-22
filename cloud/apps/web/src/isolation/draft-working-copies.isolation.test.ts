import { randomUUID } from "node:crypto";
import { prepareProtocolDeploymentContract } from "@hypequery/protocol";
import { eq, inArray } from "drizzle-orm";
import { Client } from "pg";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const discovery = vi.hoisted(() => ({ run: vi.fn() }));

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
  discoverSchema: discovery.run,
}));

import { db } from "@/db";
import {
  deploymentActivations,
  deploymentDrafts,
  member,
  projects,
  semanticDrafts,
  user,
} from "@/db/schema";
import { readDraftDeploymentContract, storeDraftRelease } from "@/lib/control-plane/drafts";
import { listProjectDrafts } from "@/lib/deployments/drafts";
import { buildChatBundle } from "@/lib/semantic-draft/publish/publish";
import {
  createWorkingDraft,
  loadDraft,
  loadOrCreateDraft,
  readDraft,
  refreshUndraftedSchemas,
  rescanSchema,
  saveBusinessProfile,
  saveDraftContract,
  startFromLive,
} from "@/lib/semantic-draft/draft/store";
import type { ProvisionedDeploymentTarget } from "@/lib/projects/provisioning";
import {
  contract,
  purgeIsolationRows,
  seedOrganisation,
  type SeededOrganisation,
  type SeededProject,
} from "./fixtures";

let acme: SeededOrganisation;
let other: SeededOrganisation;
let developer: string;
const target = (env: SeededProject) =>
  ({ project: { id: env.id }, target: env.target }) as ProvisionedDeploymentTarget;
const prepared = (name: string) => prepareProtocolDeploymentContract(contract(name)).contract;

beforeEach(async () => {
  discovery.run
    .mockReset()
    .mockResolvedValue({ database: "default", tables: [], truncated: false });
  await purgeIsolationRows();
  acme = await seedOrganisation("working");
  other = await seedOrganisation("foreign");
  developer = `iso-developer-${randomUUID()}`;
  await db.insert(user).values({
    id: developer,
    name: "Developer",
    email: `${developer}@example.com`,
    emailVerified: true,
  });
  await db.insert(member).values({
    id: randomUUID(),
    userId: developer,
    organizationId: acme.organizationId,
    role: "member",
    createdAt: new Date(),
  });
  const ids = [acme.production.id, acme.staging.id, acme.other.id, other.production.id];
  await db.update(projects).set({ currentRevision: null }).where(inArray(projects.id, ids));
  await db.delete(deploymentActivations).where(inArray(deploymentActivations.projectId, ids));
});
afterEach(purgeIsolationRows);

async function saveRelease(draftId: string, name: string) {
  const working = await readDraft(acme.production.id, draftId);
  return storeDraftRelease({
    ...buildChatBundle(prepared(name), acme.production.target),
    access: { projectId: acme.production.id, organizationId: acme.organizationId },
    principal: { kind: "session", userId: acme.ownerId },
    source: "chat",
    draftName: working!.name,
    draftId,
  });
}

/**
 * The connector's tools marked `readOnlyHint` run without the member
 * being asked, so they must leave the project exactly as it was: no draft, no
 * working copy and no claim on who authors the model.
 */
describe("read-only draft tools write nothing", () => {
  const actor = () =>
    ({
      userId: developer,
      organizationId: acme.organizationId,
      organizationSlug: "acme",
      role: "member",
      via: "oauth",
    }) as const;
  const state = async () => ({
    drafts: await db
      .select({ id: deploymentDrafts.id })
      .from(deploymentDrafts)
      .where(eq(deploymentDrafts.projectId, acme.production.id)),
    working: await db
      .select({ id: semanticDrafts.deploymentDraftId, revision: semanticDrafts.revision })
      .from(semanticDrafts)
      .where(eq(semanticDrafts.projectId, acme.production.id)),
    managedBy: (
      await db
        .select({ managedBy: projects.managedBy })
        .from(projects)
        .where(eq(projects.id, acme.production.id))
    )[0]!.managedBy,
  });
  const unowned = () =>
    db.update(projects).set({ managedBy: null }).where(eq(projects.id, acme.production.id));

  it("leaves a project with no draft without one, and unclaimed", async () => {
    const [{ connectorDraftTools }, { OperationError }] = await Promise.all([
      import("@/lib/connector/draft-runner"),
      import("@/lib/operations/errors"),
    ]);
    await unowned();
    const { tools, run } = connectorDraftTools();
    const readOnly = tools.filter((tool) => tool.annotations?.readOnlyHint === true);
    expect(readOnly.map((tool) => tool.name).sort()).toEqual([
      "check_gates",
      "check_join",
      "diff_production",
      "get_draft",
      "suggest_fields",
    ]);
    for (const tool of readOnly) {
      const call = run({
        name: tool.name,
        args: {},
        target: target(acme.production),
        actor: actor(),
        requestId: `req-${tool.name}`,
      });
      await expect(call, tool.name).rejects.toBeInstanceOf(OperationError);
      await expect(call, tool.name).rejects.toMatchObject({
        code: "DRAFT_NOT_FOUND",
        message: expect.stringContaining("drafts_open"),
      });
    }
    expect(await state()).toEqual({ drafts: [], working: [], managedBy: null });
    // Nothing was discovered either: no ClickHouse read on a call nobody approved.
    expect(discovery.run).not.toHaveBeenCalled();
  });

  it("reads an open draft without claiming the project or changing the draft", async () => {
    const working = await createWorkingDraft(target(acme.production), developer);
    await unowned();
    const before = await state();
    const mine = await loadDraft(target(acme.production), developer);
    const named = await loadDraft(target(acme.production), acme.ownerId, working.deploymentDraftId);
    expect(mine.deploymentDraftId).toBe(working.deploymentDraftId);
    expect(named.deploymentDraftId).toBe(working.deploymentDraftId);
    const { connectorDraftTools } = await import("@/lib/connector/draft-runner");
    const outcome = await connectorDraftTools().run({
      name: "get_draft",
      args: {},
      target: target(acme.production),
      actor: actor(),
      requestId: "req-get-draft",
    });
    expect(outcome.isError).toBe(false);
    expect(await state()).toEqual(before);
    expect(before.managedBy).toBeNull();
  });

  it("doesn't hydrate a saved draft that has no working copy, as drafts_findings would have", async () => {
    const working = await createWorkingDraft(target(acme.production), developer);
    await db
      .delete(semanticDrafts)
      .where(eq(semanticDrafts.deploymentDraftId, working.deploymentDraftId));
    await unowned();
    discovery.run.mockClear();
    const before = await state();
    expect(before.working).toEqual([]);
    await expect(
      loadDraft(target(acme.production), developer, working.deploymentDraftId),
    ).rejects.toThrow("drafts_open");
    // Another organisation's member can't read it either.
    await expect(
      loadDraft(target(other.production), other.ownerId, working.deploymentDraftId),
    ).rejects.toThrow("drafts_open");
    expect(await state()).toEqual(before);
    expect(discovery.run).not.toHaveBeenCalled();
    // drafts_open is what creates the working copy and claims the project.
    await loadOrCreateDraft(target(acme.production), developer, working.deploymentDraftId);
    expect(await state()).toMatchObject({ working: [{ id: working.deploymentDraftId }] });
  });
});

describe("one working copy per named draft", () => {
  it("names new drafts readably", async () => {
    const created = await createWorkingDraft(target(acme.production), developer);
    expect(created.name).toMatch(/^[a-z]+-[a-z]+-\d{2}$/);
  });

  it("creates one working copy when first loads race", async () => {
    const loads = await Promise.all(
      Array.from({ length: 5 }, () => loadOrCreateDraft(target(acme.production), developer)),
    );
    expect(new Set(loads.map((draft) => draft.deploymentDraftId)).size).toBe(1);
    const created = await db
      .select({ id: deploymentDrafts.id })
      .from(deploymentDrafts)
      .where(eq(deploymentDrafts.createdByUserId, developer));
    expect(created).toHaveLength(1);
    // Another user's first load still gets its own copy, and "New draft" is unaffected.
    const owner = await loadOrCreateDraft(target(acme.production), acme.ownerId);
    expect(owner.deploymentDraftId).not.toBe(loads[0]!.deploymentDraftId);
    const named = await createWorkingDraft(target(acme.production), developer);
    expect(named.deploymentDraftId).not.toBe(loads[0]!.deploymentDraftId);
  });

  it("makes a new implicit working copy once the previous one was archived", async () => {
    const first = await loadOrCreateDraft(target(acme.production), developer);
    const archivedAt = new Date();
    await db
      .update(deploymentDrafts)
      .set({ archivedAt })
      .where(eq(deploymentDrafts.id, first.deploymentDraftId));
    await db
      .update(semanticDrafts)
      .set({ archivedAt })
      .where(eq(semanticDrafts.deploymentDraftId, first.deploymentDraftId));
    const next = await loadOrCreateDraft(target(acme.production), developer);
    expect(next.deploymentDraftId).not.toBe(first.deploymentDraftId);
    expect(next.archived).toBe(false);
    // Naming the archived draft still finds it, as archived.
    const named = await loadOrCreateDraft(
      target(acme.production),
      developer,
      first.deploymentDraftId,
    );
    expect(named.archived).toBe(true);
  });

  it("re-reads the schema of drafts with no datasets after the connection changes", async () => {
    const empty = await createWorkingDraft(target(acme.production), acme.ownerId);
    const modelled = await createWorkingDraft(target(acme.production), developer);
    await saveDraftContract(
      acme.production.id,
      prepared("kept"),
      developer,
      modelled.deploymentDraftId,
      1,
    );
    discovery.run.mockResolvedValue({
      database: "hq_feedback",
      tables: [{ name: "responses", comment: "", supported: true, columns: [] }],
      truncated: false,
    });
    expect(await refreshUndraftedSchemas(target(acme.production), acme.ownerId)).toBe(1);
    expect((await readDraft(acme.production.id, empty.deploymentDraftId))!.schema.database).toBe(
      "hq_feedback",
    );
    // A draft with a model keeps its schema until the member rescans it.
    expect((await readDraft(acme.production.id, modelled.deploymentDraftId))!.schema.database).toBe(
      "default",
    );
  });

  it("keeps two users' contracts and business profiles independent during concurrent edits", async () => {
    const first = await createWorkingDraft(target(acme.production), acme.ownerId);
    const second = await createWorkingDraft(target(acme.production), developer);
    await Promise.all([
      saveDraftContract(
        acme.production.id,
        prepared("first"),
        acme.ownerId,
        first.deploymentDraftId,
        1,
      ),
      saveDraftContract(
        acme.production.id,
        prepared("second"),
        developer,
        second.deploymentDraftId,
        1,
      ),
    ]);
    await Promise.all([
      saveBusinessProfile(
        acme.production.id,
        { summary: "First business" },
        acme.ownerId,
        first.deploymentDraftId,
        2,
      ),
      saveBusinessProfile(
        acme.production.id,
        { summary: "Second business" },
        developer,
        second.deploymentDraftId,
        2,
      ),
    ]);
    const a = await loadOrCreateDraft(
      target(acme.production),
      acme.ownerId,
      first.deploymentDraftId,
    );
    const b = await loadOrCreateDraft(target(acme.production), developer, second.deploymentDraftId);
    expect(a.contract.datasets[0]?.source).toBe("first");
    expect(b.contract.datasets[0]?.source).toBe("second");
    expect(a.businessProfile.summary).toBe("First business");
    expect(b.businessProfile.summary).toBe("Second business");
    expect(a.createdByUserId).toBe(acme.ownerId);
    expect(b.createdByUserId).toBe(developer);
    expect((await loadOrCreateDraft(target(acme.production), developer)).deploymentDraftId).toBe(
      second.deploymentDraftId,
    );
  });

  it("refuses a stale writer to the same draft instead of silently losing the other edit", async () => {
    const working = await createWorkingDraft(target(acme.production), acme.ownerId);
    const outcomes = await Promise.allSettled([
      saveDraftContract(
        acme.production.id,
        prepared("one"),
        acme.ownerId,
        working.deploymentDraftId,
        1,
      ),
      saveDraftContract(
        acme.production.id,
        prepared("two"),
        developer,
        working.deploymentDraftId,
        1,
      ),
    ]);
    expect(outcomes.filter((x) => x.status === "fulfilled")).toHaveLength(1);
    expect(outcomes.filter((x) => x.status === "rejected")).toHaveLength(1);
    const saved = await readDraft(acme.production.id, working.deploymentDraftId);
    expect(saved?.revision).toBe(2);
    expect(saved?.createdByUserId).toBe(acme.ownerId);
  });

  it("preserves edits made while schema discovery is in progress", async () => {
    const working = await createWorkingDraft(target(acme.production), acme.ownerId);
    const sibling = await createWorkingDraft(target(acme.production), developer);
    const schema = { database: "rescanned", tables: [], truncated: false };
    discovery.run.mockImplementationOnce(async () => {
      await saveDraftContract(
        acme.production.id,
        prepared("edited"),
        developer,
        working.deploymentDraftId,
        1,
      );
      await saveBusinessProfile(
        acme.production.id,
        { summary: "Concurrent edit" },
        developer,
        working.deploymentDraftId,
        2,
      );
      return schema;
    });
    await expect(
      rescanSchema(target(acme.production), acme.ownerId, working.deploymentDraftId),
    ).resolves.toEqual(schema);
    const saved = await readDraft(acme.production.id, working.deploymentDraftId);
    expect(saved?.revision).toBe(4);
    expect(saved?.contract.datasets[0]?.source).toBe("edited");
    expect(saved?.businessProfile.summary).toBe("Concurrent edit");
    expect(saved?.schema).toEqual(schema);
    expect((await readDraft(acme.production.id, sibling.deploymentDraftId))?.revision).toBe(1);
    await expect(
      rescanSchema(target(other.production), other.ownerId, working.deploymentDraftId),
    ).rejects.toThrow("Draft not found");
  });

  it.each(["archived", "deleted", "code-managed"])(
    "rejects a draft that becomes %s during discovery",
    async (state) => {
      const working = await createWorkingDraft(target(acme.production), acme.ownerId);
      discovery.run.mockImplementationOnce(async () => {
        if (state === "archived") {
          await db
            .update(semanticDrafts)
            .set({ archivedAt: new Date() })
            .where(eq(semanticDrafts.deploymentDraftId, working.deploymentDraftId));
        } else if (state === "deleted") {
          await db
            .delete(deploymentDrafts)
            .where(eq(deploymentDrafts.id, working.deploymentDraftId));
        } else {
          await db
            .update(projects)
            .set({ managedBy: "code" })
            .where(eq(projects.protocolName, acme.production.target.project));
        }
        return { database: "rescanned", tables: [], truncated: false };
      });
      await expect(
        rescanSchema(target(acme.production), acme.ownerId, working.deploymentDraftId),
      ).rejects.toThrow(state === "deleted" ? "Draft not found" : "This draft changed");
    },
  );

  it("does not serve a working draft until a validated release is saved", async () => {
    const a = await createWorkingDraft(target(acme.production), acme.ownerId);
    const b = await createWorkingDraft(target(acme.production), developer);
    expect(
      await readDraftDeploymentContract(acme.production.target.project, a.deploymentDraftId),
    ).toBeUndefined();
    await saveRelease(a.deploymentDraftId, "saved_first");
    expect(
      (await readDraftDeploymentContract(acme.production.target.project, a.deploymentDraftId))
        ?.deployment.datasets[0]?.source,
    ).toBe("saved_first");
    expect(
      await readDraftDeploymentContract(acme.production.target.project, b.deploymentDraftId),
    ).toBeUndefined();
    const drafts = await listProjectDrafts(acme.production.id);
    expect(drafts.find((d) => d.id === b.deploymentDraftId)?.status).toBe("unsaved");
  });

  it("does not count unsaved drafts as missing releases in the aggregate inventory", async () => {
    await createWorkingDraft(target(acme.production), acme.ownerId);
    // A draft's saved release, and every published version's release and
    // activation, belong to the same project; an unsaved draft has none.
    const client = new Client({ connectionString: process.env.ISOLATION_DATABASE_URL });
    await client.connect();
    try {
      const mismatches = await client.query(`
        SELECT 'draft_latest_release_missing_or_foreign' AS check_name, count(*)::text AS mismatches
        FROM deployment_draft d
        LEFT JOIN deployment_release r
          ON r.identity = d.latest_release_identity AND r.project_id = d.project_id
        WHERE d.latest_release_identity IS NOT NULL AND r.identity IS NULL
        UNION ALL
        SELECT 'version_release_missing_or_foreign', count(*)::text
        FROM deployment_version v
        LEFT JOIN deployment_release r
          ON r.identity = v.release_identity AND r.project_id = v.project_id
        WHERE r.identity IS NULL
        UNION ALL
        SELECT 'version_activation_missing_or_foreign', count(*)::text
        FROM deployment_version v
        LEFT JOIN deployment_activation a
          ON a.revision = v.first_activation_revision AND a.project_id = v.project_id
        WHERE a.revision IS NULL
      `);
      for (const row of mismatches.rows)
        expect(row, row.check_name).toMatchObject({ mismatches: "0" });
    } finally {
      await client.end();
    }
  });

  it("loads older saved drafts into separate working copies from their own saved release", async () => {
    const id = randomUUID();
    await db.insert(deploymentDrafts).values({
      id,
      projectId: acme.production.id,
      name: "old-saved",
      source: "chat",
      createdByUserId: acme.ownerId,
    });
    await storeDraftRelease({
      ...buildChatBundle(prepared("older_release"), acme.production.target),
      access: { projectId: acme.production.id, organizationId: acme.organizationId },
      principal: { kind: "session", userId: acme.ownerId },
      source: "chat",
      draftId: id,
      draftName: "old-saved",
    });
    const working = await loadOrCreateDraft(target(acme.production), developer, id);
    expect(working.contract.datasets[0]?.source).toBe("older_release");
    expect(working.createdByUserId).toBe(acme.ownerId);
  });

  it("never falls back to another working copy for wrong-target or deleted draft IDs", async () => {
    const a = await createWorkingDraft(target(acme.production), acme.ownerId);
    const b = await createWorkingDraft(target(acme.production), developer);
    await expect(
      loadOrCreateDraft(target(other.production), other.ownerId, a.deploymentDraftId),
    ).rejects.toThrow("not found");
    await expect(
      loadOrCreateDraft(target(acme.staging), acme.ownerId, a.deploymentDraftId),
    ).rejects.toThrow("not found");
    await db.delete(deploymentDrafts).where(eq(deploymentDrafts.id, a.deploymentDraftId));
    await expect(
      loadOrCreateDraft(target(acme.production), acme.ownerId, a.deploymentDraftId),
    ).rejects.toThrow("not found");
    expect(await readDraft(acme.production.id, a.deploymentDraftId)).toBeNull();
    expect(await readDraft(acme.production.id, b.deploymentDraftId)).not.toBeNull();
  });

  it("starting from live creates another draft and retains the existing unsaved model", async () => {
    const a = await createWorkingDraft(target(acme.production), acme.ownerId);
    await saveDraftContract(
      acme.production.id,
      prepared("keep_unsaved"),
      acme.ownerId,
      a.deploymentDraftId,
      1,
    );
    const next = await startFromLive(target(acme.production), acme.ownerId);
    expect(next.deploymentDraftId).not.toBe(a.deploymentDraftId);
    expect(next.contract.datasets).toHaveLength(0);
    expect(
      (await readDraft(acme.production.id, a.deploymentDraftId))?.contract.datasets[0]?.source,
    ).toBe("keep_unsaved");
  });
});

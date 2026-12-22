import { getDraftDatasetInventory, getWorkspaceDraft } from "@/lib/datasets/overview";
import { readDraftLedgerStatus } from "@/lib/semantic-draft/evidence/ledger-store";
import type { ProtocolDeploymentContract } from "@hypequery/protocol";
import { withEndpointPaths } from "@hypequery/onboard-engine/endpoint-paths";
import { Client } from "pg";
import { randomUUID } from "node:crypto";
import { eq, inArray } from "drizzle-orm";
import { beforeEach, afterEach, describe, it, expect, vi } from "vitest";

const session = vi.hoisted(() => ({
  organizationId: "",
  userId: "",
  role: "owner",
  signedIn: true,
  target: null as unknown,
  failingGates: false,
  onValidate: undefined as (() => Promise<void>) | undefined,
}));
vi.mock("@/lib/organizations/request-context", () => ({
  getOrganizationRequestContext: async () =>
    session.signedIn
      ? {
          organization: { id: session.organizationId },
          session: { user: { id: session.userId } },
          membership: { role: session.role },
        }
      : null,
}));
vi.mock("@/lib/projects/provisioning", () => ({
  getDefaultDeploymentTarget: async () => session.target,
}));
vi.mock("@/lib/clickhouse/connection-store", () => ({
  getStoredClickHouseConnection: async () => ({
    host: "https://clickhouse.example.com",
    database: "default",
    username: "reader",
    password: "unused",
  }),
}));
vi.mock("@hypequery/onboard-engine/introspection", async (original) => ({
  ...(await original<typeof import("@hypequery/onboard-engine/introspection")>()),
  discoverSchema: async () => ({
    database: "default",
    tables: [
      {
        name: "orders",
        supported: true,
        columns: [
          { name: "status", type: "String", supported: true },
          { name: "amount", type: "Float64", supported: true },
        ],
      },
    ],
    truncated: false,
  }),
}));
// Stub sessions, target selection and remote probes; capability checks, history,
// storage and promotion use the real routes and Postgres.
vi.mock("@/lib/semantic-draft/publish/publish", async (original) => {
  const actual = await original<typeof import("@/lib/semantic-draft/publish/publish")>();
  return {
    ...actual,
    publishGates: async (
      target: ProvisionedDeploymentTarget,
      contract: import("@hypequery/protocol").ProtocolDeploymentContract,
      schema: import("@hypequery/onboard-engine/introspection").DiscoveredSchema,
    ) => {
      const { measureCheckFingerprint } = await import("@hypequery/onboard-engine/measure-checks");
      await session.onValidate?.();
      const measureChecks = contract.datasets.flatMap((dataset) =>
        dataset.measures.flatMap((measure) =>
          (["M1", "M2"] as const).map((check) => ({
            check,
            dataset: String(dataset.name),
            measure: String(measure.name),
            applicable: true,
            outcome: "passed" as const,
            reason: "Synthetic remote-query fixture",
            fingerprint: measureCheckFingerprint(contract, schema),
            proof: { sql: "SELECT fixture", result: { value: "1" }, at: "2026-10-24T00:00:00Z" },
          })),
        ),
      );
      return {
        gates: [{ gate: "execution", ok: !session.failingGates, issues: [], measureChecks }],
        bundle: session.failingGates ? null : actual.buildChatBundle(contract, target.target),
      };
    },
  };
});

import { db } from "@/db";
import {
  deploymentActivations,
  deploymentDrafts,
  deploymentCredentials,
  deploymentReleases,
  projects,
  member,
  semanticDrafts,
} from "@/db/schema";
import { POST as legacyRestore } from "@/app/api/deployments/activate/route";
import { GET as versionsList } from "@/app/api/deployments/versions/route";
import { GET as versionGet } from "@/app/api/deployments/versions/[version]/route";
import { POST as rollback } from "@/app/api/deployments/versions/[version]/rollback/route";
const versionParams = (version: string) => ({ params: Promise.resolve({ version }) });
import { GET as list, POST as create } from "@/app/api/drafts/route";
import {
  GET as get,
  PUT as put,
  PATCH as rename,
  DELETE as remove,
} from "@/app/api/drafts/[draftId]/route";
import { GET as reviewDraft } from "@/app/api/drafts/[draftId]/review/route";
import { GET as previewUpdate, POST as updateBase } from "@/app/api/drafts/[draftId]/update/route";
import { authorizeDraftResource } from "@/lib/deployments/draft-resource";
import { upgradeContract2To3 } from "@/lib/contracts";
import { readDraftUpdate, applyDraftUpdate } from "@/lib/deployments/draft-update";
import { POST as validateMeasures } from "@/app/api/drafts/[draftId]/measures/validate/route";
import { accessEditOf } from "@/lib/semantic-draft/contract/access-input";
import { measureEditOf } from "@/lib/semantic-draft/contract/measure-input";
import { POST as save } from "@/app/api/drafts/[draftId]/save/route";
import { GET as archiveGet } from "@/app/api/drafts/[draftId]/archive/route";
import { POST as reopen } from "@/app/api/drafts/[draftId]/reopen/route";
import { POST as promoteRoute } from "@/app/api/drafts/[draftId]/promote/route";
import { buildChatBundle } from "@/lib/semantic-draft/publish/publish";
import {
  storeDraftRelease,
  withDraftPromotion,
  readDraftDeploymentContract,
} from "@/lib/control-plane/drafts";
import {
  postgresDeploymentActivationRegistry,
  readVerifiedStoredDeploymentRelease,
  storeAndActivateRelease,
} from "@/lib/control-plane/postgres";
import {
  readActiveDeploymentContract,
  readPublishedDeploymentContract,
} from "@/lib/control-plane/active-contract";
import { createWorkingDraft, readDraft, saveDraftContract } from "@/lib/semantic-draft/draft/store";
import type { ProvisionedDeploymentTarget } from "@/lib/projects/provisioning";
import {
  contract,
  seedOrganisation,
  purgeIsolationRows,
  type SeededOrganisation,
} from "./fixtures";

/** The shared fixture, with the authenticated access the app's drafts require (0014 §2). */
function cloudContract(table: string) {
  const model = contract(table);
  return {
    ...model,
    datasets: model.datasets.map((dataset) => ({
      ...dataset,
      description: dataset.name,
      dimensions: dataset.dimensions.map((dimension) => ({
        ...dimension,
        label: dimension.name,
        description: dimension.name,
      })),
      measures: dataset.measures.map((measure) => ({
        ...measure,
        label: measure.name,
        description: measure.name,
      })),
      endpoint: {
        ...dataset.endpoint,
        access: { kind: "authenticated", roles: [], scopes: [] },
      },
    })),
  };
}

let acme: SeededOrganisation;
let foreign: SeededOrganisation;
let target: ProvisionedDeploymentTarget;
let published: string;
const params = (draftId: string) => ({ params: Promise.resolve({ draftId }) });
function request(method = "GET", body?: unknown) {
  return new Request("http://localhost:3000/api/drafts", {
    method,
    headers: {
      origin: "http://localhost:3000",
      "content-type": "application/json",
      "sec-fetch-site": "same-origin",
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}
// The current UI supplies the working revision it reviewed; remote checks are stubbed above.
async function promote(request: Request, context: { params: Promise<{ draftId: string }> }) {
  const { draftId } = await context.params;
  const [working] = await db
    .select({ revision: semanticDrafts.revision })
    .from(semanticDrafts)
    .where(eq(semanticDrafts.deploymentDraftId, draftId));
  const body = await request
    .clone()
    .json()
    .catch(() => ({}));
  return promoteRoute(
    new Request(request, {
      body: JSON.stringify({
        ...body,
        ...(body.expectedWorkingRevision === undefined && working
          ? { expectedWorkingRevision: working.revision }
          : {}),
      }),
    }),
    context,
  );
}
async function newDraft(name = "next-model", fromRevision?: string) {
  const response = await create(
    request("POST", { name, ...(fromRevision ? { fromRevision } : {}) }),
  );
  expect(response.status).toBe(201);
  return (await response.json()).draft.id as string;
}
async function view(id: string) {
  const response = await get(request(), params(id));
  expect(response.status).toBe(200);
  return (await response.json()).draft;
}
async function saveBody(id: string) {
  const draft = await view(id);
  return { expectedRevision: draft.revision, expectedDraftIdentity: draft.draftIdentity };
}

beforeEach(async () => {
  await purgeIsolationRows();
  acme = await seedOrganisation("draft-api");
  foreign = await seedOrganisation("draft-api-foreign");
  await db.insert(member).values({
    id: `${acme.organizationId}-developer`,
    organizationId: acme.organizationId,
    userId: foreign.ownerId,
    role: "member",
    createdAt: new Date(),
  });
  const ids = [acme.production.id, acme.staging.id, acme.other.id];
  await db.update(projects).set({ currentRevision: null }).where(inArray(projects.id, ids));
  await db.delete(deploymentActivations).where(inArray(deploymentActivations.projectId, ids));
  const project = (await db.select().from(projects).where(eq(projects.id, acme.production.id)))[0]!;
  target = { project, target: acme.production.target };
  Object.assign(session, {
    organizationId: acme.organizationId,
    userId: acme.ownerId,
    role: "owner",
    signedIn: true,
    target,
    failingGates: false,
    onValidate: undefined,
  });
  const draft = await createWorkingDraft(target, acme.ownerId);
  // Chat publication stores contracts with endpoint paths filled in.
  const live = withEndpointPaths(cloudContract("orders") as unknown as ProtocolDeploymentContract);
  const bundle = buildChatBundle(live, target.target);
  await storeDraftRelease({
    ...bundle,
    access: { projectId: project.id, organizationId: acme.organizationId },
    principal: { kind: "session", userId: acme.ownerId },
    source: "chat",
    draftId: draft.deploymentDraftId,
    draftName: draft.name,
  });
  const result = await withDraftPromotion(
    {
      draftId: draft.deploymentDraftId,
      baseRevision: null,
      readLedgerStatus: readDraftLedgerStatus,
    },
    () =>
      postgresDeploymentActivationRegistry.activate({
        target: target.target,
        releaseIdentity: bundle.releaseIdentity,
        expectedRevision: null,
      }),
  );
  if (result.status === "conflict") throw new Error("Failed to seed published history");
  published = result.activation.revision;
});
afterEach(purgeIsolationRows);

describe("named draft resource API", () => {
  it("renders a code draft's saved model without exposing a sibling project or reviving a deleted name", async () => {
    const env = acme.other;
    await storeDraftRelease({
      ...buildChatBundle(contract("orders"), acme.other.target),
      access: { projectId: env.id, organizationId: acme.organizationId },
      principal: { kind: "session", userId: acme.ownerId },
      source: "code",
      draftName: "readonly-code",
    });
    const code = (
      await db.select().from(deploymentDrafts).where(eq(deploymentDrafts.projectId, env.id))
    )[0]!;
    const preview = await getDraftDatasetInventory(env.id, acme.other.target, code.id);
    expect(preview?.source).toBe("code");
    expect(preview?.workspace.viewing?.datasets[0]?.source).toBe("orders");
    expect(preview?.workspace.activeReleaseIdentity).toBeNull();
    expect(
      await getWorkspaceDraft(acme.production.id, acme.production.target, code.id),
    ).toBeUndefined();
    expect(
      await getDraftDatasetInventory(foreign.production.id, foreign.production.target, code.id),
    ).toBeUndefined();
    await db.delete(deploymentDrafts).where(eq(deploymentDrafts.id, code.id));
    expect(await getDraftDatasetInventory(env.id, acme.other.target, code.id)).toBeUndefined();
  });

  it("reviews the exact saved model and lets a Developer publish that reviewed version", async () => {
    const id = await newDraft();
    const working = await view(id);
    working.contract.datasets[0].description = "Reviewed publication";
    expect(
      (
        await put(
          request("PUT", { contract: working.contract, expectedRevision: working.revision }),
          params(id),
        )
      ).status,
    ).toBe(200);
    expect((await save(request("POST", await saveBody(id)), params(id))).status).toBe(200);
    session.userId = foreign.ownerId;
    session.role = "member";
    const response = await reviewDraft(request(), params(id));
    expect(response.status).toBe(200);
    const { review } = await response.json();
    expect(review).toMatchObject({
      draftId: id,
      canPublish: true,
      stale: false,
      workingChanges: false,
      expectedRevision: published,
      nextVersion: "v2",
    });
    expect(
      review.diff.changes.some((change: { fields: { field: string }[] }) =>
        change.fields.some((field) => field.field === "description"),
      ),
    ).toBe(true);
    const promoted = await promote(
      request("POST", {
        releaseIdentity: review.releaseIdentity,
        expectedRevision: review.expectedRevision,
      }),
      params(id),
    );
    expect(promoted.status).toBe(201);
    expect((await promoted.json()).version.label).toBe("v2");
    const after = await reviewDraft(request(), params(id));
    expect((await after.json()).review).toMatchObject({
      canPublish: false,
      blockedReason: "This draft is archived.",
    });
  });

  it("blocks review publication when working changes have not reached the staging model", async () => {
    const id = await newDraft();
    const working = await view(id);
    working.contract.datasets[0].description = "Saved staging model";
    await put(
      request("PUT", { contract: working.contract, expectedRevision: working.revision }),
      params(id),
    );
    await save(request("POST", await saveBody(id)), params(id));
    const saved = await view(id);
    saved.contract.datasets[0].description = "Not saved to staging";
    await put(
      request("PUT", { contract: saved.contract, expectedRevision: saved.revision }),
      params(id),
    );
    const response = await reviewDraft(request(), params(id));
    expect(response.status).toBe(200);
    const { review } = await response.json();
    expect(review).toMatchObject({ canPublish: false, workingChanges: true });
    expect(review.after.datasets[0].description).toBe("Not saved to staging");
    expect(review.canPrepare).toBe(true);
  });

  it("blocks a stale draft's review and refuses its promotion even against the newly reviewed Production revision", async () => {
    const older = await newDraft("older-review");
    const newer = await newDraft("newer-review");
    for (const id of [older, newer]) {
      const draft = await view(id);
      draft.contract.datasets[0].description = id;
      await put(
        request("PUT", { contract: draft.contract, expectedRevision: draft.revision }),
        params(id),
      );
      await save(request("POST", await saveBody(id)), params(id));
    }
    const latest = await view(newer);
    expect(
      (
        await promote(
          request("POST", {
            releaseIdentity: latest.latestReleaseIdentity,
            expectedRevision: published,
          }),
          params(newer),
        )
      ).status,
    ).toBe(201);
    const { review } = await (await reviewDraft(request(), params(older))).json();
    expect(review).toMatchObject({ canPublish: false, stale: true });
    expect(
      (
        await promote(
          request("POST", {
            releaseIdentity: review.releaseIdentity,
            expectedRevision: review.expectedRevision,
          }),
          params(older),
        )
      ).status,
    ).toBe(409);
  });

  it("refuses a saved model with corrupt immutable release bytes", async () => {
    const id = await newDraft();
    const working = await view(id);
    working.contract.datasets[0].description = "Unique review model";
    await put(
      request("PUT", { contract: working.contract, expectedRevision: working.revision }),
      params(id),
    );
    const saved = await save(request("POST", await saveBody(id)), params(id));
    const identity = (await saved.json()).releaseIdentity;
    await db
      .update(deploymentReleases)
      .set({ canonical: "tampered" })
      .where(eq(deploymentReleases.identity, identity));
    const response = await reviewDraft(request(), params(id));
    expect(response.status).toBe(409);
    expect(await response.json()).not.toHaveProperty("review");
  });

  it("reviews an owned working draft before staging and refuses foreign access", async () => {
    const id = await newDraft();
    const response = await reviewDraft(request(), params(id));
    expect(response.status).toBe(200);
    const { review } = await response.json();
    expect(review).toMatchObject({
      draftId: id,
      releaseIdentity: "",
      canPublish: false,
      workingChanges: true,
    });
    expect(review.after).toEqual((await view(id)).contract);
    session.organizationId = foreign.organizationId;
    const foreignResponse = await reviewDraft(request(), params(id));
    expect(foreignResponse.status).toBe(404);
    expect(await foreignResponse.json()).not.toHaveProperty("review");
  });

  it("previews measure edits without writing, then persists with the existing revision guard", async () => {
    const id = await newDraft();
    const original = await view(id);
    const measures = original.contract.datasets[0].measures.map(measureEditOf);
    measures[0].label = "Total sales";
    const response = await validateMeasures(
      request("POST", { dataset: "orders", expectedRevision: original.revision, measures }),
      params(id),
    );
    expect(response.status).toBe(200);
    const candidate = await response.json();
    expect(candidate.references[0].columns).toEqual(["amount"]);
    expect((await view(id)).revision).toBe(original.revision);
    expect((await view(id)).contract).toEqual(original.contract);
    expect(
      (
        await put(
          request("PUT", { contract: candidate.contract, expectedRevision: original.revision }),
          params(id),
        )
      ).status,
    ).toBe(200);
    expect((await view(id)).contract.datasets[0].measures[0].label).toBe("Total sales");
    expect(
      (
        await validateMeasures(
          request("POST", { dataset: "orders", expectedRevision: original.revision, measures }),
          params(id),
        )
      ).status,
    ).toBe(409);
  });

  it("validates access with measures without writes and saves both with the same CAS", async () => {
    const id = await newDraft();
    const original = await view(id);
    const measures = original.contract.datasets[0].measures.map(measureEditOf);
    measures[0].label = "Sales";
    const access = accessEditOf(original.contract.datasets[0]);
    access.endpoint!.roles = ["reader"];
    access.endpoint!.scopes = ["orders:read"];
    access.tenantRequired = true;
    access.tenantField = "status";
    access.endpoint!.tenantKind = "required";
    access.endpoint!.tenantColumn = "status";
    access.limits.maxResultSize = "100";
    const body = { dataset: "orders", expectedRevision: original.revision, measures, access };
    const response = await validateMeasures(request("POST", body), params(id));
    expect(response.status, JSON.stringify(await response.clone().json())).toBe(200);
    const candidate = await response.json();
    expect((await view(id)).contract).toEqual(original.contract);
    expect(
      (
        await put(
          request("PUT", { contract: candidate.contract, expectedRevision: original.revision }),
          params(id),
        )
      ).status,
    ).toBe(200);
    expect((await view(id)).contract.datasets[0]).toMatchObject({
      tenant: { kind: "required", field: "status" },
      limits: { maxResultSize: 100 },
      endpoint: { access: { roles: ["reader"], scopes: ["orders:read"] } },
      measures: [{ label: "Sales" }],
    });
    expect(
      (
        await put(
          request("PUT", { contract: original.contract, expectedRevision: original.revision }),
          params(id),
        )
      ).status,
    ).toBe(409);
    expect((await validateMeasures(request("POST", body), params(id))).status).toBe(409);
  });

  it("rejects invalid access, cross-origin preview and code-managed edits", async () => {
    const id = await newDraft();
    const original = await view(id);
    const access = accessEditOf(original.contract.datasets[0]);
    access.limits.maxResultSize = "0";
    const body = {
      dataset: "orders",
      expectedRevision: original.revision,
      measures: original.contract.datasets[0].measures.map(measureEditOf),
      access,
    };
    expect((await validateMeasures(request("POST", body), params(id))).status).toBe(422);
    const hostile = new Request("http://localhost:3000/api/drafts", {
      method: "POST",
      headers: { origin: "https://evil.example" },
      body: JSON.stringify(body),
    });
    expect((await validateMeasures(hostile, params(id))).status).toBe(403);
    await db.update(projects).set({ managedBy: "code" }).where(eq(projects.id, target.project.id));
    expect((await validateMeasures(request("POST", body), params(id))).status).toBe(409);
  });

  it("keeps invalid measures out of storage and scopes validation to the caller's organization", async () => {
    const id = await newDraft();
    const original = await view(id);
    const measures = original.contract.datasets[0].measures.map(measureEditOf);
    measures[0].field = "unknown_column";
    const body = { dataset: "orders", expectedRevision: original.revision, measures };
    expect((await validateMeasures(request("POST", body), params(id))).status).toBe(422);
    expect((await view(id)).contract).toEqual(original.contract);
    session.organizationId = foreign.organizationId;
    expect((await validateMeasures(request("POST", body), params(id))).status).toBe(404);
  });

  it("requires a signed-in organization member on every resource operation", async () => {
    const id = await newDraft();
    session.signedIn = false;
    for (const response of [
      await create(request("POST", { name: "unsigned" })),
      await validateMeasures(request("POST", {}), params(id)),
      await reviewDraft(request(), params(id)),
      await list(request()),
      await get(request(), params(id)),
      await put(request("PUT", {}), params(id)),
      await save(request("POST", {}), params(id)),
      await remove(request("DELETE"), params(id)),
    ])
      expect(response.status).toBe(401);
  });

  it.each(["owner", "admin", "member", "analyst"])(
    "enforces the full API role matrix for %s",
    async (role) => {
      session.role = role;
      const created = await create(request("POST", { name: "role-model" }));
      if (role === "analyst") {
        expect(created.status).toBe(403);
        const id = (await db.select().from(deploymentDrafts))[0]!.id;
        for (const response of [
          await list(request()),
          await validateMeasures(request("POST", {}), params(id)),
          await reviewDraft(request(), params(id)),
          await get(request(), params(id)),
          await put(request("PUT", {}), params(id)),
          await save(request("POST", {}), params(id)),
          await rename(request("PATCH", { name: "renamed" }), params(id)),
          await remove(request("DELETE"), params(id)),
          await promote(request("POST", {}), params(id)),
        ])
          expect(response.status).toBe(403);
        return;
      }
      expect(created.status).toBe(201);
      const id = (await created.json()).draft.id;
      expect((await list(request())).status).toBe(200);
      const draft = await view(id);
      const changed = structuredClone(draft.contract);
      changed.datasets[0].description = "Changed by developer";
      expect(
        (
          await put(
            request("PUT", { contract: changed, expectedRevision: draft.revision }),
            params(id),
          )
        ).status,
      ).toBe(200);
      const saved = await save(request("POST", await saveBody(id)), params(id));
      expect(saved.status).toBe(200);
      const { releaseIdentity } = await saved.json();
      expect(
        (
          await promote(
            request("POST", { releaseIdentity, expectedRevision: published }),
            params(id),
          )
        ).status,
      ).toBe(201);
      // Published and archived, with its release live: neither renamed nor deleted.
      expect((await rename(request("PATCH", { name: "renamed" }), params(id))).status).toBe(409);
      expect((await remove(request("DELETE"), params(id))).status).toBe(409);
      const spare = await newDraft("role-spare");
      expect((await rename(request("PATCH", { name: "renamed" }), params(spare))).status).toBe(200);
      expect((await remove(request("DELETE"), params(spare))).status).toBe(200);
      expect((await get(request(), params(spare))).status).toBe(404);
      expect(await readDraft(acme.production.id, spare)).toBeNull();
    },
  );

  describe("stale-draft base update", () => {
    async function staleDraft(conflicting = false) {
      const id = await newDraft("mine");
      const mine = await view(id);
      mine.contract.datasets[0].measures[0].label = "Local label";
      expect(
        (
          await put(
            request("PUT", { contract: mine.contract, expectedRevision: mine.revision }),
            params(id),
          )
        ).status,
      ).toBe(200);
      const saved = await save(request("POST", await saveBody(id)), params(id));
      const oldSaved = (await saved.json()).releaseIdentity;
      const otherId = await newDraft("other");
      const other = await view(otherId);
      if (conflicting) other.contract.datasets[0].measures[0].label = "Production label";
      else other.contract.datasets[0].description = "Production description";
      expect(
        (
          await put(
            request("PUT", { contract: other.contract, expectedRevision: other.revision }),
            params(otherId),
          )
        ).status,
      ).toBe(200);
      const otherSave = await save(request("POST", await saveBody(otherId)), params(otherId));
      const releaseIdentity = (await otherSave.json()).releaseIdentity;
      expect(
        (
          await promote(
            request("POST", { releaseIdentity, expectedRevision: published }),
            params(otherId),
          )
        ).status,
      ).toBe(201);
      return { id, oldSaved };
    }
    async function preview(id: string) {
      const response = await previewUpdate(request(), params(id));
      expect(response.status).toBe(200);
      return (await response.json()).update;
    }
    function body(
      update: Awaited<ReturnType<typeof readDraftUpdate>>["update"],
      action = "apply",
      resolutions = {},
    ) {
      return {
        action,
        expectedRevision: update.workingRevision,
        expectedBaseRevision: update.baseRevision,
        expectedPublishedRevision: update.publishedRevision,
        expectedReleaseIdentity: update.latestReleaseIdentity,
        resolutions,
      };
    }

    it("previews without writes, applies independent changes, and requires fresh staging before publish", async () => {
      const { id, oldSaved } = await staleDraft();
      const before = await view(id);
      const update = await preview(id);
      expect(update.canApply).toBe(true);
      expect(await view(id)).toEqual(before);
      const result = await updateBase(request("POST", body(update)), params(id));
      expect(result.status).toBe(200);
      const after = await view(id);
      expect(after.revision).toBe(before.revision + 1);
      expect(after.baseRevision).toBe(update.publishedRevision);
      expect(after.latestReleaseIdentity).toBeNull();
      expect(after.contract.datasets[0].description).toBe("Production description");
      expect(after.contract.datasets[0].measures[0].label).toBe("Local label");
      expect(
        (
          await promote(
            request("POST", {
              releaseIdentity: oldSaved,
              expectedRevision: update.publishedRevision,
            }),
            params(id),
          )
        ).status,
      ).toBe(409);
      // Old immutable staging content remains stored, but its pointer is invalidated.
      expect(await readVerifiedStoredDeploymentRelease(oldSaved)).toBeDefined();
      const saved = await save(request("POST", await saveBody(id)), params(id));
      expect(saved.status).toBe(200);
      expect(
        (
          await promote(
            request("POST", {
              releaseIdentity: (await saved.json()).releaseIdentity,
              expectedRevision: update.publishedRevision,
            }),
            params(id),
          )
        ).status,
      ).toBe(201);
    });

    it("requires every conflicting value to be chosen explicitly and recomputes preview from storage", async () => {
      const { id } = await staleDraft(true);
      const update = await preview(id);
      expect(update.canApply).toBe(false);
      expect(update.conflicts).toHaveLength(1);
      expect((await updateBase(request("POST", body(update)), params(id))).status).toBe(422);
      const resolutions = { [update.conflicts[0].id]: "published" };
      const checked = await updateBase(
        request("POST", body(update, "preview", resolutions)),
        params(id),
      );
      expect(checked.status).toBe(200);
      expect((await checked.json()).update.canApply).toBe(true);
      expect((await view(id)).baseRevision).toBe(published);
      expect(
        (await updateBase(request("POST", body(update, "apply", resolutions)), params(id))).status,
      ).toBe(200);
      expect((await view(id)).contract.datasets[0].measures[0].label).toBe("Production label");
    });

    it("refuses stale generation tokens, unknown choices and client-supplied model replacements", async () => {
      const { id } = await staleDraft(true);
      const update = await preview(id);
      for (const extra of [
        { expectedRevision: update.workingRevision - 1 },
        { expectedBaseRevision: null },
        { expectedPublishedRevision: published },
        { expectedReleaseIdentity: null },
        { resolutions: { unknown: "draft" } },
      ]) {
        expect(
          (await updateBase(request("POST", { ...body(update), ...extra }), params(id))).status,
        ).toBe(409);
      }
      expect(
        (
          await updateBase(
            request("POST", { ...body(update), contract: update.contract }),
            params(id),
          )
        ).status,
      ).toBe(400);
      expect((await view(id)).baseRevision).toBe(published);
    });

    it.each(["working", "published", "saved", "base", "archived"])(
      "rejects a %s change after preview inside the atomic apply",
      async (kind) => {
        const { id } = await staleDraft();
        const auth = await authorizeDraftResource(request(), id, true);
        if (auth.response) throw new Error("fixture authorization failed");
        const { update } = await readDraftUpdate(auth);
        const before = await view(id);
        const client = new Client({ connectionString: process.env.ISOLATION_DATABASE_URL });
        await client.connect();
        try {
          if (kind === "working")
            await client.query(
              "UPDATE semantic_draft SET revision=revision+1 WHERE deployment_draft_id=$1",
              [id],
            );
          if (kind === "published")
            await client.query("UPDATE project SET current_revision=$1 WHERE id=$2", [
              published,
              acme.production.id,
            ]);
          if (kind === "saved")
            await client.query(
              "UPDATE deployment_draft SET latest_release_identity=NULL WHERE id=$1",
              [id],
            );
          if (kind === "base")
            await client.query("UPDATE deployment_draft SET base_revision=NULL WHERE id=$1", [id]);
          if (kind === "archived")
            await client.query(
              "UPDATE semantic_draft SET archived_at=now() WHERE deployment_draft_id=$1",
              [id],
            );
          await expect(applyDraftUpdate(auth, update)).rejects.toThrow(/changed/);
          const working = await readDraft(acme.production.id, id);
          expect(working!.contract).toEqual(before.contract);
        } finally {
          await client.end();
        }
      },
    );

    it("allows only one concurrent apply for the same preview", async () => {
      const { id } = await staleDraft();
      const auth = await authorizeDraftResource(request(), id, true);
      if (auth.response) throw new Error("fixture authorization failed");
      const { update } = await readDraftUpdate(auth);
      const results = await Promise.allSettled([
        applyDraftUpdate(auth, update),
        applyDraftUpdate(auth, update),
      ]);
      expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
      expect(results.filter((result) => result.status === "rejected")).toHaveLength(1);
      expect((await view(id)).revision).toBe(update.workingRevision + 1);
    });

    it("requires publisher capability and organization ownership for preview and apply", async () => {
      const { id } = await staleDraft();
      session.signedIn = false;
      expect((await previewUpdate(request(), params(id))).status).toBe(401);
      expect((await updateBase(request("POST", {}), params(id))).status).toBe(401);
      session.signedIn = true;
      session.role = "analyst";
      expect((await previewUpdate(request(), params(id))).status).toBe(403);
      expect((await updateBase(request("POST", {}), params(id))).status).toBe(403);
      session.role = "owner";
      session.organizationId = foreign.organizationId;
      expect((await previewUpdate(request(), params(id))).status).toBe(404);
      expect((await updateBase(request("POST", {}), params(id))).status).toBe(404);
    });

    it("refuses current and code-authored drafts and enforces same-origin writes", async () => {
      const id = await newDraft();
      expect((await previewUpdate(request(), params(id))).status).toBe(409);
      await db.update(deploymentDrafts).set({ source: "code" }).where(eq(deploymentDrafts.id, id));
      expect((await previewUpdate(request(), params(id))).status).toBe(409);
      const evil = new Request("http://localhost:3000/api/drafts", {
        method: "POST",
        headers: { origin: "https://foreign.example" },
        body: "{}",
      });
      expect((await updateBase(evil, params(id))).status).toBe(403);
    });
  });

  it("copies an older published revision and refuses stale promotion after another draft publishes", async () => {
    const newer = await newDraft("newer");
    const old = published;
    const working = await view(newer);
    working.contract.datasets[0].description = "New published model";
    expect(
      (
        await put(
          request("PUT", { contract: working.contract, expectedRevision: working.revision }),
          params(newer),
        )
      ).status,
    ).toBe(200);
    const saved = await save(request("POST", await saveBody(newer)), params(newer));
    const releaseIdentity = (await saved.json()).releaseIdentity;
    expect(
      (await promote(request("POST", { releaseIdentity, expectedRevision: old }), params(newer)))
        .status,
    ).toBe(201);
    const historic = await newDraft("from-history", old);
    const draft = await view(historic);
    expect(draft.baseRevision).toBe(old);
    expect(draft.stale).toBe(true);
    // Drafts are edited in the contract 3 shape, so the copy is the
    // published contract upgraded, with nothing else changed.
    expect(draft.contract).toEqual(
      upgradeContract2To3((await readPublishedDeploymentContract(target.target, old))!.deployment),
    );
    const savedHistoric = await save(request("POST", await saveBody(historic)), params(historic));
    expect(savedHistoric.status).toBe(200);
    const pointer = (await savedHistoric.json()).releaseIdentity;
    expect(
      (
        await promote(
          request("POST", { releaseIdentity: pointer, expectedRevision: draft.currentRevision }),
          params(historic),
        )
      ).status,
    ).toBe(409);
  });

  it("never treats foreign, sibling-project or unsaved releases as published versions", async () => {
    for (const revision of [foreign.production.revision, acme.staging.revision, "f".repeat(64)])
      expect(
        (await create(request("POST", { name: "bad-source", fromRevision: revision }))).status,
      ).toBe(404);
    const id = await newDraft();
    const saved = await save(request("POST", await saveBody(id)), params(id));
    expect(
      (
        await create(
          request("POST", {
            name: "staging-source",
            fromRevision: (await saved.json()).releaseIdentity,
          }),
        )
      ).status,
    ).toBe(404);
    session.organizationId = foreign.organizationId;
    expect((await get(request(), params(id))).status).toBe(404);
    expect((await put(request("PUT", {}), params(id))).status).toBe(404);
    expect((await save(request("POST", {}), params(id))).status).toBe(404);
    expect((await remove(request("DELETE"), params(id))).status).toBe(404);
  });

  it("resolves the draft target independently of the currently selected project", async () => {
    const id = await newDraft();
    session.target = null;
    const draft = await view(id);
    expect(draft.projectId).toBe(acme.production.id);
    expect(
      (
        await put(
          request("PUT", { contract: draft.contract, expectedRevision: draft.revision }),
          params(id),
        )
      ).status,
    ).toBe(200);
    expect((await save(request("POST", await saveBody(id)), params(id))).status).toBe(200);
  });

  it("rejects stale edits and invalid field changes without replacing the working copy", async () => {
    const id = await newDraft();
    const draft = await view(id);
    const changed = structuredClone(draft.contract);
    changed.datasets[0].description = "First writer";
    expect(
      (
        await put(
          request("PUT", { contract: changed, expectedRevision: draft.revision }),
          params(id),
        )
      ).status,
    ).toBe(200);
    expect(
      (
        await put(
          request("PUT", { contract: draft.contract, expectedRevision: draft.revision }),
          params(id),
        )
      ).status,
    ).toBe(409);
    const invalid = structuredClone(changed);
    invalid.datasets[0].measures[0].field = "missing_column";
    const failed = await put(
      request("PUT", { contract: invalid, expectedRevision: draft.revision + 1 }),
      params(id),
    );
    expect(failed.status).toBe(422);
    expect((await failed.json()).gates[1].issues[0].path).toContain("measures");
    expect((await view(id)).contract).toEqual(changed);
  });

  it("returns the identity Save checks when an edit omits an endpoint path", async () => {
    const id = await newDraft();
    const draft = await view(id);
    const changed = structuredClone(draft.contract);
    delete changed.datasets[0].endpoint.path;
    const edited = await put(
      request("PUT", { contract: changed, expectedRevision: draft.revision }),
      params(id),
    );
    expect(edited.status).toBe(200);
    const { draft: working } = await edited.json();
    expect(working.contract.datasets[0].endpoint.path).toBeDefined();
    expect(working.draftIdentity).toBe((await view(id)).draftIdentity);
    const saved = await save(
      request("POST", {
        expectedRevision: working.revision,
        expectedDraftIdentity: working.draftIdentity,
      }),
      params(id),
    );
    expect(saved.status).toBe(200);
  });

  it("keeps the saved pointer unchanged when validation fails or a working edit races Save", async () => {
    const id = await newDraft();
    const body = await saveBody(id);
    session.failingGates = true;
    expect((await save(request("POST", body), params(id))).status).toBe(422);
    expect(await readDraftDeploymentContract(target.target.project, id)).toBeUndefined();
    session.failingGates = false;
    session.onValidate = async () => {
      const draft = (await readDraft(target.project.id, id))!;
      await saveDraftContract(target.project.id, draft.contract, acme.ownerId, id, draft.revision);
    };
    expect((await save(request("POST", body), params(id))).status).toBe(409);
    expect(await readDraftDeploymentContract(target.target.project, id)).toBeUndefined();
    expect((await save(request("POST", body), params(id))).status).toBe(409);
  });

  it("allows Developers to edit others' drafts but only delete their own; Admin can delete either", async () => {
    const id = await newDraft();
    session.role = "member";
    session.userId = foreign.ownerId;
    const draft = await view(id);
    expect(
      (
        await put(
          request("PUT", { contract: draft.contract, expectedRevision: draft.revision }),
          params(id),
        )
      ).status,
    ).toBe(200);
    expect((await remove(request("DELETE"), params(id))).status).toBe(404);
    session.role = "admin";
    expect((await remove(request("DELETE"), params(id))).status).toBe(200);
  });

  it("rejects duplicate names, code ownership, malformed requests and cross-origin mutations", async () => {
    const id = await newDraft();
    expect((await create(request("POST", { name: "next-model" }))).status).toBe(409);
    expect((await create(request("POST", { name: "Invalid Name" }))).status).toBe(400);
    expect((await create(request("POST", { name: "valid", fromRevision: "v999" }))).status).toBe(
      400,
    );
    expect((await put(request("PUT", { contract: {} }), params(id))).status).toBe(400);
    const hostile = new Request("http://localhost:3000/api/drafts", {
      method: "POST",
      headers: { origin: "https://evil.example" },
      body: "{}",
    });
    expect((await create(hostile)).status).toBe(403);
    await db.update(projects).set({ managedBy: "code" }).where(eq(projects.id, target.project.id));
    expect((await create(request("POST", { name: "code-model" }))).status).toBe(409);
    expect(
      (
        await put(
          request("PUT", { contract: cloudContract("orders"), expectedRevision: 1 }),
          params(id),
        )
      ).status,
    ).toBe(409);
  });
});

async function publishModel(name: string, description: string) {
  const id = await newDraft(name);
  const draft = await view(id);
  draft.contract.datasets[0].description = description;
  expect(
    (
      await put(
        request("PUT", { contract: draft.contract, expectedRevision: draft.revision }),
        params(id),
      )
    ).status,
  ).toBe(200);
  const saved = await save(request("POST", await saveBody(id)), params(id));
  const releaseIdentity = (await saved.json()).releaseIdentity;
  const response = await promote(
    request("POST", { releaseIdentity, expectedRevision: draft.currentRevision }),
    params(id),
  );
  expect(response.status).toBe(201);
  return { id, ...(await response.json()) };
}

describe("versioned publish and rollback", () => {
  it("numbers publications and snapshots publisher provenance independently of the release creator", async () => {
    const id = await newDraft("created-by-admin");
    const working = await view(id);
    working.contract.datasets[0].description = "Production by someone else";
    expect(
      (
        await put(
          request("PUT", { contract: working.contract, expectedRevision: working.revision }),
          params(id),
        )
      ).status,
    ).toBe(200);
    const saved = await save(request("POST", await saveBody(id)), params(id));
    session.userId = foreign.ownerId;
    session.role = "member";
    const response = await promote(
      request("POST", {
        releaseIdentity: (await saved.json()).releaseIdentity,
        expectedRevision: published,
      }),
      params(id),
    );
    expect(response.status).toBe(201);
    const result = await response.json();
    expect(result.version).toMatchObject({
      number: 2,
      label: "v2",
      draftId: id,
      draftName: "created-by-admin",
      publishedByUserId: foreign.ownerId,
      createdByUserId: acme.ownerId,
      source: "chat",
      baseRevision: published,
    });
    session.role = "admin";
    await rename(request("PATCH", { name: "later-name" }), params(id));
    await remove(request("DELETE"), params(id));
    const history = await (await versionsList(request())).json();
    expect(history.currentVersion).toBe("v2");
    expect(history.versions.map((v: { label: string }) => v.label)).toEqual(["v2", "v1"]);
    expect(history.versions[0].draftName).toBe("created-by-admin");
    const snapshot = await (await versionGet(request(), versionParams("v2"))).json();
    expect(snapshot.contract.datasets[0].description).toBe("Production by someone else");
  });

  it("rolls back immediately, keeps versions and open drafts, and advances the next publish to v3", async () => {
    const second = await publishModel("second", "Second version");
    const open = await newDraft("open-unsaved");
    const before = await view(open);
    const response = await rollback(
      request("POST", { expectedRevision: second.activation.revision }),
      versionParams("v1"),
    );
    expect(response.status).toBe(201);
    const restored = await response.json();
    expect(restored.version.label).toBe("v1");
    const copied = await create(request("POST", { name: "from-active-v1", fromVersion: "v1" }));
    expect(copied.status).toBe(201);
    const copy = await view((await copied.json()).draft.id);
    expect(copy.baseRevision).toBe(restored.activation.revision);
    expect(copy.stale).toBe(false);

    expect((await readActiveDeploymentContract(target.target))!.releaseIdentity).toBe(
      restored.version.releaseIdentity,
    );
    const history = await (await versionsList(request())).json();
    expect(history.currentVersion).toBe("v1");
    expect(history.versions.map((v: { label: string }) => v.label)).toEqual(["v2", "v1"]);
    const retained = await view(open);
    expect(retained.contract).toEqual(before.contract);
    expect(retained.revision).toBe(before.revision);
    expect(retained.stale).toBe(true);
    const activation = (
      await db
        .select()
        .from(deploymentActivations)
        .where(eq(deploymentActivations.revision, restored.activation.revision))
    )[0]!;
    expect(activation.action).toBe("rollback");
    expect(activation.activatedByUserId).toBe(acme.ownerId);
    // Retrying with the now-stale revision is idempotent, not a conflict.
    const retried = await rollback(
      request("POST", { expectedRevision: second.activation.revision }),
      versionParams("v1"),
    );
    expect(retried.status).toBe(200);
    expect((await retried.json()).activation.revision).toBe(restored.activation.revision);
    expect(
      (
        await rollback(
          request("POST", { expectedRevision: second.activation.revision }),
          versionParams("v2"),
        )
      ).status,
    ).toBe(409);
    expect(
      (
        await rollback(
          request("POST", { expectedRevision: restored.activation.revision }),
          versionParams("v1"),
        )
      ).status,
    ).toBe(200);
    expect((await publishModel("third", "Third version")).version.label).toBe("v3");
  });

  it("only allocates a version for the winner of concurrent publishes", async () => {
    const ids = await Promise.all([newDraft("parallel-a"), newDraft("parallel-b")]);
    const releases: string[] = [];
    for (const [i, id] of ids.entries()) {
      const draft = await view(id);
      draft.contract.datasets[0].description = `Concurrent writer ${i}`;
      await put(
        request("PUT", { contract: draft.contract, expectedRevision: draft.revision }),
        params(id),
      );
      const saved = await save(request("POST", await saveBody(id)), params(id));
      releases.push((await saved.json()).releaseIdentity);
    }
    const responses = await Promise.all(
      ids.map((id, i) =>
        promote(
          request("POST", { releaseIdentity: releases[i], expectedRevision: published }),
          params(id),
        ),
      ),
    );
    expect(responses.map((r) => r.status).sort()).toEqual([201, 409]);
    const history = await (await versionsList(request())).json();
    expect(history.versions.map((v: { label: string }) => v.label)).toEqual(["v2", "v1"]);
    expect((await publishModel("after-race", "After the race")).version.label).toBe("v3");
  });

  it("answers a double-clicked or retried publish of the same draft as already active", async () => {
    const id = await newDraft("double-click");
    const draft = await view(id);
    draft.contract.datasets[0].description = "Double click";
    await put(
      request("PUT", { contract: draft.contract, expectedRevision: draft.revision }),
      params(id),
    );
    const saved = await (await save(request("POST", await saveBody(id)), params(id))).json();
    const body = { releaseIdentity: saved.releaseIdentity, expectedRevision: published };
    const first = await promote(request("POST", body), params(id));
    expect(first.status).toBe(201);
    const retry = await promote(request("POST", body), params(id));
    expect(retry.status).toBe(200);
    expect(await retry.json()).toMatchObject({ status: "already-active" });
    const history = await (await versionsList(request())).json();
    expect(history.versions.map((v: { label: string }) => v.label)).toEqual(["v2", "v1"]);
  });

  it("says a release saved only to a draft must be published from the draft", async () => {
    const id = await newDraft("draft-only");
    const draft = await view(id);
    draft.contract.datasets[0].description = "Draft only";
    await put(
      request("PUT", { contract: draft.contract, expectedRevision: draft.revision }),
      params(id),
    );
    const saved = await (await save(request("POST", await saveBody(id)), params(id))).json();
    const response = await legacyRestore(
      request("POST", { releaseIdentity: saved.releaseIdentity, expectedRevision: published }),
    );
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ reason: "draft-release" });
  });

  it("keeps the legacy restore-by-release API mapped to the existing version", async () => {
    const second = await publishModel("second", "Second version");
    const original = (await (await versionGet(request(), versionParams("v1"))).json()).version;
    const response = await legacyRestore(
      request("POST", {
        releaseIdentity: original.releaseIdentity,
        expectedRevision: second.activation.revision,
      }),
    );
    expect(response.status).toBe(201);
    const history = await (await versionsList(request())).json();
    expect(history.currentVersion).toBe("v1");
    expect(history.versions).toHaveLength(2);
  });

  it("can reactivate an older version even when a later publication has identical release content", async () => {
    const original = (await (await versionGet(request(), versionParams("v1"))).json()).contract;
    await publishModel("different", "Different model");
    const id = await newDraft("repeated-content");
    const working = await view(id);
    await put(
      request("PUT", { contract: original, expectedRevision: working.revision }),
      params(id),
    );
    const saved = await save(request("POST", await saveBody(id)), params(id));
    const result = await promote(
      request("POST", {
        releaseIdentity: (await saved.json()).releaseIdentity,
        expectedRevision: working.currentRevision,
      }),
      params(id),
    );
    expect(result.status).toBe(201);
    const current = await result.json();
    expect(current.version.label).toBe("v3");
    const restored = await rollback(
      request("POST", { expectedRevision: current.activation.revision }),
      versionParams("v1"),
    );
    expect(restored.status).toBe(201);
    expect((await (await versionsList(request())).json()).currentVersion).toBe("v1");
  });

  it.each(["owner", "admin", "member", "analyst"])(
    "gates version read and rollback for %s",
    async (role) => {
      const current = (await publishModel("second", "Second version")).activation.revision;
      session.role = role;
      expect((await versionsList(request())).status).toBe(role === "analyst" ? 403 : 200);
      expect((await versionGet(request(), versionParams("v1"))).status).toBe(
        role === "analyst" ? 403 : 200,
      );
      expect(
        (await rollback(request("POST", { expectedRevision: current }), versionParams("v1")))
          .status,
      ).toBe(role === "analyst" ? 403 : 201);
    },
  );

  it("creates a draft from v1 while preserving its old Production base", async () => {
    await publishModel("second", "Second version");
    const response = await create(request("POST", { name: "from-v1", fromVersion: "v1" }));
    expect(response.status).toBe(201);
    const draft = await view((await response.json()).draft.id);
    expect(draft.baseRevision).toBe(published);
    expect(draft.stale).toBe(true);
    expect((await create(request("POST", { name: "bad", fromVersion: "v999" }))).status).toBe(404);
    expect(
      (await create(request("POST", { name: "bad", fromVersion: "v1", fromRevision: published })))
        .status,
    ).toBe(400);
  });

  it("keeps CLI deployments immediate and idempotent, recording the deploy credential", async () => {
    const env = acme.other;
    const project = (await db.select().from(projects).where(eq(projects.id, env.id)))[0]!;
    const credentialId = randomUUID();
    await db.insert(deploymentCredentials).values({
      id: credentialId,
      projectId: env.id,
      createdByUserId: acme.ownerId,
      label: "CLI test",
      hashedToken: randomUUID(),
      tokenPrefix: "unused",
      expiresAt: new Date(Date.now() + 60000),
    });
    const bundle = buildChatBundle(contract("orders"), acme.other.target);
    const input = {
      ...bundle,
      principal: {
        kind: "credential" as const,
        userId: acme.ownerId,
        credentialId,
        projectId: env.id,
        scope: "deploy:submit",
      },
      access: { projectId: env.id, organizationId: acme.organizationId },
      source: "code" as const,
    };
    expect(await storeAndActivateRelease(input)).toBe("accepted");
    expect(await storeAndActivateRelease(input)).toBe("already-exists");
    const active = (await postgresDeploymentActivationRegistry.current(acme.other.target))!;
    expect(active.releaseIdentity).toBe(bundle.releaseIdentity);
    expect(Object.keys(active)).not.toContain("publishedVersion");
    session.target = { project, target: acme.other.target };
    const history = await (await versionsList(request())).json();
    expect(history.versions).toHaveLength(1);
    expect(history.versions[0]).toMatchObject({
      label: "v1",
      source: "code",
      publishedByCredentialId: credentialId,
    });
    expect((await create(request("POST", { name: "forbidden" }))).status).toBe(409);
  });

  it("paginates versions and rejects foreign, missing, unsigned and cross-origin requests", async () => {
    await publishModel("second", "Second version");
    const paged = new Request("http://localhost:3000/api/deployments/versions?limit=1", {
      headers: request().headers,
    });
    const first = await (await versionsList(paged)).json();
    expect(first.versions[0].label).toBe("v2");
    expect(first.nextBefore).toBe(2);
    const next = await (
      await versionsList(
        new Request("http://localhost:3000/api/deployments/versions?limit=1&before=2", {
          headers: request().headers,
        }),
      )
    ).json();
    expect(next.versions[0].label).toBe("v1");
    expect(
      (await rollback(request("POST", { expectedRevision: published }), versionParams("v999")))
        .status,
    ).toBe(404);
    const hostile = new Request("http://localhost:3000/api/deployments/versions", {
      method: "POST",
      headers: { origin: "https://evil.example" },
      body: "{}",
    });
    expect((await rollback(hostile, versionParams("v1"))).status).toBe(403);
    session.signedIn = false;
    expect((await versionsList(request())).status).toBe(401);
    session.signedIn = true;
    session.organizationId = foreign.organizationId;
    session.target = null;
    expect((await versionGet(request(), versionParams("v1"))).status).toBe(404);
  });
});

describe("published draft archive and reopen", () => {
  async function archived(id: string) {
    const response = await archiveGet(request(), params(id));
    expect(response.status).toBe(200);
    return (await response.json()).archive;
  }
  const pins = (snapshot: { baseRevision: string; releaseIdentity: string }) => ({
    expectedBaseRevision: snapshot.baseRevision,
    expectedReleaseIdentity: snapshot.releaseIdentity,
  });

  it("archives the published snapshot, removes staging and keeps it out of open drafts", async () => {
    const result = await publishModel("completed", "Completed model");
    expect(result.draftArchived).toBe(true);
    const snapshot = await archived(result.id);
    expect(snapshot.publishedVersion).toBe("v2");
    expect(snapshot.contract.datasets[0].description).toBe("Completed model");
    expect((await readDraft(acme.production.id, result.id))?.archived).toBe(true);
    expect(await readDraftDeploymentContract(target.target.project, result.id)).toBeUndefined();
    const open = (await (await list(request())).json()).drafts;
    expect(open.some((draft: { id: string }) => draft.id === result.id)).toBe(false);
    const closed = (
      await (
        await list(
          new Request("http://localhost:3000/api/drafts?archived=true", {
            headers: request().headers,
          }),
        )
      ).json()
    ).drafts;
    expect(
      closed.some(
        (draft: { id: string }) =>
          draft.id === result.id && Boolean((draft as { archivedAt?: string }).archivedAt),
      ),
    ).toBe(true);
    const current = await view(result.id);
    expect(
      (
        await put(
          request("PUT", { contract: current.contract, expectedRevision: current.revision }),
          params(result.id),
        )
      ).status,
    ).toBe(409);
  });

  it("reopens the exact snapshot without changing Published, version history or the saved base", async () => {
    const first = await publishModel("completed", "Completed model");
    const snapshot = await archived(first.id);
    await publishModel("newer", "Newer live model");
    const before = await postgresDeploymentActivationRegistry.current(target.target);
    const versionsBefore = await (await versionsList(request())).json();
    session.userId = foreign.ownerId;
    session.role = "member";
    expect((await reopen(request("POST", pins(snapshot)), params(first.id))).status).toBe(200);
    expect(await postgresDeploymentActivationRegistry.current(target.target)).toEqual(before);
    expect(await (await versionsList(request())).json()).toEqual(versionsBefore);
    const restored = await view(first.id);
    expect(restored.archived).toBe(false);
    expect(restored.baseRevision).toBe(snapshot.baseRevision);
    expect(restored.stale).toBe(true);
    expect(restored.contract.datasets[0].description).toBe("Completed model");
    expect((await reopen(request("POST", pins(snapshot)), params(first.id))).status).toBe(409);
    expect((await archiveGet(request(), params(first.id))).status).toBe(409);
  });

  it("refuses stale reopen pins and cross-organisation, Analyst and cross-origin access", async () => {
    const result = await publishModel("completed", "Completed model");
    const snapshot = await archived(result.id);
    expect(
      (
        await reopen(
          request("POST", { ...pins(snapshot), expectedBaseRevision: "a".repeat(64) }),
          params(result.id),
        )
      ).status,
    ).toBe(409);
    expect(
      (
        await reopen(
          request("POST", { ...pins(snapshot), expectedReleaseIdentity: "a".repeat(64) }),
          params(result.id),
        )
      ).status,
    ).toBe(409);
    expect((await reopen(request("POST", {}), params(result.id))).status).toBe(400);
    session.role = "analyst";
    expect((await reopen(request("POST", pins(snapshot)), params(result.id))).status).toBe(403);
    expect((await archiveGet(request(), params(result.id))).status).toBe(403);
    session.role = "owner";
    session.organizationId = foreign.organizationId;
    expect((await reopen(request("POST", pins(snapshot)), params(result.id))).status).toBe(404);
    session.organizationId = acme.organizationId;
    expect(
      (
        await reopen(
          new Request("http://localhost:3000/api/drafts", {
            method: "POST",
            headers: { origin: "https://foreign.example", "content-type": "application/json" },
            body: JSON.stringify(pins(snapshot)),
          }),
          params(result.id),
        )
      ).status,
    ).toBe(403);
    expect((await readDraft(acme.production.id, result.id))?.archived).toBe(true);
  });

  it("refuses stale staging proof while preserving newer unpublished working changes", async () => {
    const id = await newDraft("newer-work");
    const draft = await view(id);
    draft.contract.datasets[0].description = "Saved publication";
    expect(
      (
        await put(
          request("PUT", { contract: draft.contract, expectedRevision: draft.revision }),
          params(id),
        )
      ).status,
    ).toBe(200);
    const saved = await (await save(request("POST", await saveBody(id)), params(id))).json();
    const newer = await view(id);
    newer.contract.datasets[0].description = "Unpublished work";
    expect(
      (
        await put(
          request("PUT", { contract: newer.contract, expectedRevision: newer.revision }),
          params(id),
        )
      ).status,
    ).toBe(200);
    const response = await promote(
      request("POST", { releaseIdentity: saved.releaseIdentity, expectedRevision: published }),
      params(id),
    );
    expect(response.status).toBe(422);
    const after = await view(id);
    expect(after.archived).toBe(false);
    expect(after.contract.datasets[0].description).toBe("Unpublished work");
    expect(after.baseRevision).toBe(after.currentRevision);
    expect(
      (await readPublishedDeploymentContract(target.target))?.deployment.datasets[0]?.description,
    ).not.toBe("Saved publication");
  });

  it("archives a matching draft whose saved model is already live without creating a version", async () => {
    const id = await newDraft("already-live");
    const saved = await (await save(request("POST", await saveBody(id)), params(id))).json();
    const before = await postgresDeploymentActivationRegistry.current(target.target);
    const response = await promote(
      request("POST", { releaseIdentity: saved.releaseIdentity, expectedRevision: published }),
      params(id),
    );
    expect(response.status).toBe(200);
    expect((await response.json()).draftArchived).toBe(true);
    expect(await postgresDeploymentActivationRegistry.current(target.target)).toEqual(before);
    expect((await archived(id)).publishedVersion).toBe("v1");
  });
});

describe("archive lifecycle concurrency", () => {
  it("preserves a working edit that supersedes the captured publication revision", async () => {
    const id = await newDraft("racing-work");
    const working = await view(id);
    working.contract.datasets[0].description = "To publish";
    expect(
      (
        await put(
          request("PUT", { contract: working.contract, expectedRevision: working.revision }),
          params(id),
        )
      ).status,
    ).toBe(200);
    const saved = await (await save(request("POST", await saveBody(id)), params(id))).json();
    const captured = await readDraft(acme.production.id, id);
    const later = await view(id);
    later.contract.datasets[0].description = "Concurrent edit retained";
    expect(
      (
        await put(
          request("PUT", { contract: later.contract, expectedRevision: later.revision }),
          params(id),
        )
      ).status,
    ).toBe(200);
    const result = await withDraftPromotion(
      {
        draftId: id,
        baseRevision: published,
        archiveWorkingRevision: captured!.revision,
        readLedgerStatus: readDraftLedgerStatus,
      },
      () =>
        postgresDeploymentActivationRegistry.activate({
          target: target.target,
          releaseIdentity: saved.releaseIdentity,
          expectedRevision: published,
        }),
    );
    expect(result.status).toBe("activated");
    const after = await view(id);
    expect(after.archived).toBe(false);
    expect(after.contract.datasets[0].description).toBe("Concurrent edit retained");
  });
  it("allows only one of two concurrent reopen requests", async () => {
    const result = await publishModel("reopen-race", "Archived model");
    const snapshot = (await (await archiveGet(request(), params(result.id))).json()).archive;
    const body = {
      expectedBaseRevision: snapshot.baseRevision,
      expectedReleaseIdentity: snapshot.releaseIdentity,
    };
    const responses = await Promise.all([
      reopen(request("POST", body), params(result.id)),
      reopen(request("POST", body), params(result.id)),
    ]);
    expect(responses.map((response) => response.status).sort()).toEqual([200, 409]);
  });
});

import { and, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Minted embed tokens and the claims tenant authority, end to end
 * against a real Postgres (decision 0015 §1).
 *
 * Minting, credential lookup, target access, the active contract and the
 * request log are real. The remote executor is stubbed, as in the REST
 * gateway suite: what reaches it is what these tests inspect.
 */

const mocks = vi.hoisted(() => ({
  dispatchDatasetRequest: vi.fn(),
  getSession: vi.fn(),
}));

vi.mock("@/auth", () => ({
  auth: { api: { getSession: mocks.getSession } },
}));
vi.mock("@/lib/gateway/dataset-dispatch", () => ({
  dispatchDatasetRequest: mocks.dispatchDatasetRequest,
}));

import { POST as mintRoute } from "@/app/api/gateway/[project]/embed/tokens/route";
import { POST } from "@/app/api/gateway/[project]/execute/[...path]/route";
import { POST as customerPOST } from "@/app/api/customer-gateway/[[...path]]/route";
import { db } from "@/db";
import { embedTenants, gatewayCredentials, gatewayRequestLogs } from "@/db/schema";
import { readEmbedSettings, saveAllowedOrigins } from "@/lib/embed-settings/store";
import { authorizeMcpRequest } from "@/lib/mcp/authorization";
import { createAuthorizedDiscoveryExecutor } from "@/lib/mcp-catalog/discovery";
import { openMcpSession, readMcpSession } from "@/lib/mcp/sessions";
import { readActiveDeploymentContract } from "@/lib/control-plane/active-contract";
import { handleExecuteRequest } from "@/lib/gateway/execute-handler";
import { createGatewayCredential } from "@/lib/gateway-credentials/store";
import {
  createEmbedPermissionSet,
  createEmbedTenant,
  deleteEmbedPermissionSet,
  deleteEmbedTenant,
  listEmbedTenants,
  MAX_FIRST_USE_TENANTS,
  registerTenantOnFirstUse,
  syncEmbedTenants,
  updateEmbedTenant,
} from "@/lib/embed-access/store";
import { POST as syncRoute } from "@/app/api/gateway/[project]/embed/tenants/route";
import { serverEnvironment } from "@/lib/config/server-environment";
import { signEmbedToken } from "@/lib/embed-tokens/token";
import {
  purgeIsolationRows,
  seedOrganisation,
  type SeededProject,
  type SeededOrganisation,
} from "./fixtures";

const DATASET_PATH = ["api", "analytics", "datasets", "orders", "query"];
/** Saves acme's embed settings at whatever revision they're at now. */
async function saveSettings(
  projectId: string,
  origins: readonly string[],
  tenantRegistration?: "automatic" | "listed",
) {
  const { revision } = await readEmbedSettings(projectId);
  const saved = await saveAllowedOrigins(projectId, origins, revision, tenantRegistration);
  if (saved === "stale") throw new Error("embed settings changed during the test");
}

const CONSTRAINTS = [{ filter: "account_id", operator: "eq", value: 42 }];

let acme: SeededOrganisation;
let globex: SeededOrganisation;
let boundKey: string;
let boundCredentialId: string;
let trustedKey: string;
let oauthKey: string;
let northwindId: string;
let globexSetId: string;
let stagingSetId: string;

beforeAll(async () => {
  await purgeIsolationRows();
  acme = await seedOrganisation("acme");
  globex = await seedOrganisation("globex");
  const bound = await createGatewayCredential({
    projectId: acme.production.id,
    createdByUserId: acme.ownerId,
    label: "embed backend",
    roles: ["analyst"],
    scopes: [],
    tenantAuthority: { kind: "bound", tenants: ["northwind", "contoso"] },
  });
  boundKey = bound.token;
  boundCredentialId = bound.id;
  trustedKey = (
    await createGatewayCredential({
      projectId: acme.production.id,
      createdByUserId: acme.ownerId,
      label: "trusted backend",
      roles: ["analyst"],
      scopes: [],
    })
  ).token;
  oauthKey = (
    await createGatewayCredential({
      projectId: acme.production.id,
      createdByUserId: acme.ownerId,
      label: "oauth grant",
      roles: ["analyst"],
      scopes: [],
      kind: "oauth",
      tenantAuthority: { kind: "bound", tenants: ["northwind"] },
    })
  ).token;

  for (const tenantKey of ["northwind", "contoso", "a-new-customer"]) {
    const tenant = await createEmbedTenant(acme.production.id, {
      tenantKey,
      displayName: tenantKey,
      enabled: true,
    });
    if (tenantKey === "northwind") northwindId = tenant.id;
  }
  // The same name in another organisation must never satisfy acme's tokens.
  await createEmbedTenant(globex.production.id, {
    tenantKey: "globex-only",
    displayName: "Globex only",
    enabled: true,
  });
  for (const project of [acme.production, globex.production, acme.staging]) {
    const created = await createEmbedPermissionSet(project.id, {
      name: "shipper",
      label: "Shipper",
      datasets: { orders: { dimensions: "*", measures: "*" } },
      starterPrompts: [],
      allowExport: false,
      showQuery: true,
      modelTier: "standard",
      limits: { messagesPerUserPerDay: 50, messagesPerTenantPerDay: 1_000 },
    });
    if (project === globex.production) globexSetId = created.id;
    if (project === acme.staging) stagingSetId = created.id;
  }
  await createEmbedPermissionSet(globex.production.id, {
    name: "globex-only",
    label: "Globex only",
    datasets: { orders: { dimensions: "*", measures: "*" } },
    starterPrompts: [],
    allowExport: false,
    showQuery: true,
    modelTier: "standard",
    limits: { messagesPerUserPerDay: 50, messagesPerTenantPerDay: 1_000 },
  });
  await createEmbedPermissionSet(acme.production.id, {
    name: "no-orders",
    label: "No orders",
    datasets: {},
    starterPrompts: [],
    allowExport: false,
    showQuery: true,
    modelTier: "standard",
    limits: { messagesPerUserPerDay: 50, messagesPerTenantPerDay: 1_000 },
  });
});

afterAll(async () => {
  await purgeIsolationRows();
});

beforeEach(() => {
  mocks.dispatchDatasetRequest.mockReset();
  mocks.dispatchDatasetRequest.mockImplementation(async () => Response.json({ data: [] }));
  mocks.getSession.mockReset();
  mocks.getSession.mockResolvedValue(null);
});

function params(project: SeededProject) {
  return Promise.resolve({
    project: project.protocolName,
  });
}

async function mint(
  project: SeededProject,
  key: string,
  body: Record<string, unknown> = { subject: "user-17", tenantId: "northwind" },
) {
  body = { permissionSet: "shipper", ...body };
  const response = await mintRoute(
    new Request(`https://app.hypequery.test/api/gateway/${project.protocolName}/embed/tokens`, {
      method: "POST",
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
    { params: params(project) },
  );
  return {
    response,
    token: response.ok ? ((await response.json()) as { token: string }).token : "",
  };
}

function call(project: SeededProject, headers: Record<string, string>) {
  return POST(
    new Request(
      `https://app.hypequery.test/api/gateway/${project.protocolName}/execute/${DATASET_PATH.join("/")}`,
      {
        method: "POST",
        headers: { "content-type": "application/json", ...headers },
        body: JSON.stringify({ measures: ["revenue"] }),
      },
    ),
    {
      params: Promise.resolve({
        project: project.protocolName,
        path: DATASET_PATH,
      }),
    },
  );
}

function dispatched() {
  expect(mocks.dispatchDatasetRequest).toHaveBeenCalledTimes(1);
  return mocks.dispatchDatasetRequest.mock.calls[0]?.[0] as {
    projectId: string;
    principal: { subject: string; roles: readonly string[]; scopes: readonly string[] };
    tenantId: string | undefined;
    constraints: readonly unknown[];
  };
}

async function sync(project: SeededProject, key: string, tenants: unknown[]) {
  return syncRoute(
    new Request(`https://app.hypequery.test/api/gateway/${project.protocolName}/embed/tenants`, {
      method: "POST",
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
      body: JSON.stringify({ tenants }),
    }),
    { params: params(project) },
  );
}

describe("embed tokens (real Postgres)", () => {
  it("mints for a permitted tenant and runs as that end user, tenant and constraints", async () => {
    const minted = await mint(acme.production, boundKey, {
      subject: "user-17",
      tenantId: "northwind",
      constraints: CONSTRAINTS,
    });
    expect(minted.response.status).toBe(201);

    const response = await call(acme.production, { authorization: `Bearer ${minted.token}` });

    expect(response.status).toBe(200);
    const sent = dispatched();
    expect(sent.projectId).toBe(acme.production.id);
    expect(sent.tenantId).toBe("northwind");
    expect(sent.constraints).toEqual(CONSTRAINTS);
    // The permission set crosses to the executor as Core's visibility record.
    const visibility = (sent as unknown as { fieldVisibility: { datasets: object } })
      .fieldVisibility;
    expect(visibility).toMatchObject({ kind: "hypequery-field-visibility", version: 1 });
    expect(Object.keys(visibility.datasets)).toEqual(["orders"]);
    expect(sent.principal).toEqual({
      subject: `embed:${boundCredentialId}:user-17`,
      roles: ["analyst"],
      scopes: [],
    });

    const requestId = response.headers.get("x-hypequery-request-id") ?? "";
    const [log] = await db
      .select()
      .from(gatewayRequestLogs)
      .where(eq(gatewayRequestLogs.requestId, requestId));
    expect(log).toMatchObject({
      projectId: acme.production.id,
      actorKind: "credential",
      actorId: boundCredentialId,
      tenantId: "northwind",
    });
  });

  it("never makes a dataset query readable cross-origin (cross-origin access covers only the embed API)", async () => {
    const minted = await mint(acme.production, boundKey);
    const response = await call(acme.production, {
      authorization: `Bearer ${minted.token}`,
      origin: "https://evil.example",
    });
    expect(response.headers.get("access-control-allow-origin")).toBeNull();
  });

  it("refuses to mint for a tenant the credential may not serve", async () => {
    expect(
      (await mint(acme.production, boundKey, { subject: "u", tenantId: "globex" })).response.status,
    ).toBe(403);
  });

  it("refuses to mint with an OAuth grant or another target's key", async () => {
    expect((await mint(acme.production, oauthKey)).response.status).toBe(403);
    expect((await mint(acme.staging, boundKey)).response.status).toBe(401);
    expect((await mint(globex.production, boundKey)).response.status).toBe(401);
  });

  it.each([
    ["a sibling project of the same organisation", () => acme.staging],
    ["the same organisation's other project", () => acme.other],
    ["another organisation", () => globex.production],
  ])("refuses a token at %s before anything executes", async (_, elsewhere) => {
    const { token } = await mint(acme.production, boundKey);
    const response = await call(elsewhere(), { authorization: `Bearer ${token}` });

    expect(response.status).toBe(401);
    expect(mocks.dispatchDatasetRequest).not.toHaveBeenCalled();
  });

  it("refuses a tenant header that tries to switch tenants, even to a permitted one", async () => {
    const { token } = await mint(acme.production, boundKey);
    const response = await call(acme.production, {
      authorization: `Bearer ${token}`,
      "x-hypequery-tenant-id": "contoso",
    });
    expect(response.status).toBe(403);
    expect(mocks.dispatchDatasetRequest).not.toHaveBeenCalled();
  });

  it("lets a trusted backend mint for any tenant, and only that tenant", async () => {
    const { token } = await mint(acme.production, trustedKey, {
      subject: "user-9",
      tenantId: "a-new-customer",
    });
    const response = await call(acme.production, { authorization: `Bearer ${token}` });
    expect(response.status).toBe(200);
    expect(dispatched().tenantId).toBe("a-new-customer");
  });

  it("follows the minting credential's live state: narrowed tenants, then revocation", async () => {
    const { token } = await mint(acme.production, boundKey);
    try {
      await db
        .update(gatewayCredentials)
        .set({ tenantAuthority: { kind: "bound", tenants: ["contoso"] } })
        .where(eq(gatewayCredentials.id, boundCredentialId));
      const narrowed = await call(acme.production, { authorization: `Bearer ${token}` });
      expect(narrowed.status).toBe(403);

      await db
        .update(gatewayCredentials)
        .set({ tenantAuthority: { kind: "bound", tenants: ["northwind"] }, revokedAt: new Date() })
        .where(eq(gatewayCredentials.id, boundCredentialId));
      const revoked = await call(acme.production, { authorization: `Bearer ${token}` });
      expect(revoked.status).toBe(401);
      expect(mocks.dispatchDatasetRequest).not.toHaveBeenCalled();
    } finally {
      await db
        .update(gatewayCredentials)
        .set({
          tenantAuthority: { kind: "bound", tenants: ["northwind", "contoso"] },
          revokedAt: null,
        })
        .where(eq(gatewayCredentials.id, boundCredentialId));
    }
  });

  it("refuses an embed token on a draft staging route", async () => {
    const { token } = await mint(acme.production, boundKey);
    const readSnapshot = vi.fn(readActiveDeploymentContract);
    const response = await handleExecuteRequest(
      new Request("https://app.hypequery.test/draft", {
        method: "POST",
        headers: { authorization: `Bearer ${token}` },
      }),
      DATASET_PATH,
      { target: acme.production.target, readSnapshot, draftId: "draft-1" },
    );
    expect(response.status).toBe(404);
    expect(readSnapshot).not.toHaveBeenCalled();
  });

  it("refuses a malformed or truncated embed token without falling back to the session", async () => {
    mocks.getSession.mockResolvedValue({ user: { id: acme.ownerId } });
    const { token } = await mint(acme.production, boundKey);
    for (const broken of [token.slice(0, -4), "hqemb_v1_not-a-jwt"]) {
      const response = await call(acme.production, {
        authorization: `Bearer ${broken}`,
        "sec-fetch-site": "same-origin",
      });
      expect(response.status).toBe(401);
    }
    expect(mocks.getSession).not.toHaveBeenCalled();
    expect(mocks.dispatchDatasetRequest).not.toHaveBeenCalled();
  });

  it("mints only for registered tenants when the project lists customers", async () => {
    await saveSettings(acme.production.id, [], "listed");
    try {
      for (const tenantId of ["unregistered", "globex-only"]) {
        expect(
          (await mint(acme.production, trustedKey, { subject: "u", tenantId })).response.status,
        ).toBe(403);
      }
      const [row] = await db
        .select({ id: embedTenants.id })
        .from(embedTenants)
        .where(
          and(
            eq(embedTenants.projectId, acme.production.id),
            eq(embedTenants.tenantKey, "unregistered"),
          ),
        );
      expect(row).toBeUndefined();
    } finally {
      await saveSettings(acme.production.id, [], "automatic");
    }
  });

  it("registers a new customer on first use, but never re-enables a disabled one", async () => {
    const first = await mint(acme.production, trustedKey, { subject: "u", tenantId: "first-seen" });
    expect(first.response.status).toBe(201);
    const [registered] = await db
      .select({ enabled: embedTenants.enabled, firstUse: embedTenants.firstUse })
      .from(embedTenants)
      .where(
        and(
          eq(embedTenants.projectId, acme.production.id),
          eq(embedTenants.tenantKey, "first-seen"),
        ),
      );
    expect(registered).toEqual({ enabled: true, firstUse: true });
    expect((await call(acme.production, { authorization: `Bearer ${first.token}` })).status).toBe(
      200,
    );
    // Another organisation's registry is never consulted or changed.
    const [elsewhere] = await db
      .select({ id: embedTenants.id })
      .from(embedTenants)
      .where(
        and(
          eq(embedTenants.projectId, globex.production.id),
          eq(embedTenants.tenantKey, "first-seen"),
        ),
      );
    expect(elsewhere).toBeUndefined();
    // Once the customer's backend syncs it, it's a listed customer, not a first-use one.
    await syncEmbedTenants(acme.production.id, [{ id: "first-seen", name: "First seen" }]);
    const [synced] = await db
      .select({ enabled: embedTenants.enabled, firstUse: embedTenants.firstUse })
      .from(embedTenants)
      .where(
        and(
          eq(embedTenants.projectId, acme.production.id),
          eq(embedTenants.tenantKey, "first-seen"),
        ),
      );
    expect(synced).toEqual({ enabled: true, firstUse: false });

    await updateEmbedTenant(acme.production.id, northwindId, { enabled: false });
    try {
      expect(
        (await mint(acme.production, trustedKey, { subject: "u", tenantId: "northwind" })).response
          .status,
      ).toBe(403);
    } finally {
      await updateEmbedTenant(acme.production.id, northwindId, { enabled: true });
    }
  });

  it("keeps a removed customer removed until an Admin adds it back", async () => {
    const tenantRow = async (tenantKey: string) =>
      (
        await db
          .select()
          .from(embedTenants)
          .where(
            and(
              eq(embedTenants.projectId, acme.production.id),
              eq(embedTenants.tenantKey, tenantKey),
            ),
          )
      )[0];
    expect(
      (await mint(acme.production, trustedKey, { subject: "u", tenantId: "churned" })).response
        .status,
    ).toBe(201);
    const registered = await tenantRow("churned");
    expect(await deleteEmbedTenant(acme.production.id, registered!.id)).toBe(true);
    expect(
      (await listEmbedTenants(acme.production.id)).some((tenant) => tenant.tenantKey === "churned"),
    ).toBe(false);
    // Its next token neither registers it again nor gets in.
    expect(
      (await mint(acme.production, trustedKey, { subject: "u", tenantId: "churned" })).response
        .status,
    ).toBe(403);
    expect(await tenantRow("churned")).toMatchObject({ enabled: false });
    // An Admin adding it back revives the same key as a listed customer.
    const revived = await createEmbedTenant(acme.production.id, {
      tenantKey: "churned",
      displayName: "Churned Ltd",
      enabled: true,
    });
    expect(revived).toMatchObject({ tenantKey: "churned", enabled: true, firstUse: false });
    expect(
      (await mint(acme.production, trustedKey, { subject: "u", tenantId: "churned" })).response
        .status,
    ).toBe(201);
    // A live tenant with that key still conflicts.
    await expect(
      createEmbedTenant(acme.production.id, {
        tenantKey: "churned",
        displayName: "Again",
        enabled: true,
      }),
    ).rejects.toThrow();
  });

  it("registers only for a real permission set, under the project's cap", async () => {
    const count = async () =>
      (
        await db
          .select({ id: embedTenants.id })
          .from(embedTenants)
          .where(
            and(eq(embedTenants.projectId, acme.production.id), eq(embedTenants.firstUse, true)),
          )
      ).length;
    const before = await count();
    await mint(acme.production, trustedKey, {
      subject: "u",
      tenantId: "typo-set",
      permissionSet: "missing",
    });
    await registerTenantOnFirstUse(acme.production.id, "forged-set", globexSetId);
    expect(await count()).toBe(before);

    const long = "k".repeat(128);
    await registerTenantOnFirstUse(acme.staging.id, long, stagingSetId);
    const [named] = await db
      .select({ displayName: embedTenants.displayName })
      .from(embedTenants)
      .where(and(eq(embedTenants.projectId, acme.staging.id), eq(embedTenants.tenantKey, long)));
    expect(named?.displayName).toHaveLength(120);

    await db.execute(sql`
      INSERT INTO embed_tenant (id, project_id, tenant_key, display_name, first_use)
      SELECT gen_random_uuid()::text, ${acme.staging.id}, 'bulk-' || n, 'bulk-' || n, true
      FROM generate_series(1, ${MAX_FIRST_USE_TENANTS}) AS n
    `);
    await registerTenantOnFirstUse(acme.staging.id, "one-too-many", stagingSetId);
    const [overflow] = await db
      .select({ id: embedTenants.id })
      .from(embedTenants)
      .where(
        and(
          eq(embedTenants.projectId, acme.staging.id),
          eq(embedTenants.tenantKey, "one-too-many"),
        ),
      );
    expect(overflow).toBeUndefined();
  });

  it("refuses a permission set name from another project or none at all", async () => {
    for (const permissionSet of ["missing", "globex-only"]) {
      const { response } = await mint(acme.production, boundKey, {
        subject: "u",
        tenantId: "northwind",
        permissionSet,
      });
      expect(response.status).toBe(400);
    }
  });

  it("refuses a validly signed token naming another project's permission set", async () => {
    const { token } = await mint(acme.production, boundKey);
    const claims = JSON.parse(
      Buffer.from(token.slice("hqemb_v1_".length).split(".")[1]!, "base64url").toString(),
    ) as { hq: { cid: string } };
    const forged = await signEmbedToken(
      {
        credentialId: claims.hq.cid,
        target: acme.production.target,
        subject: "u",
        tenantId: "northwind",
        permissionSetId: globexSetId,
        constraints: [],
      },
      serverEnvironment().embedSigningKeys!,
      { ttlSeconds: 300 },
    );
    expect((await call(acme.production, { authorization: `Bearer ${forged.token}` })).status).toBe(
      403,
    );
    expect(mocks.dispatchDatasetRequest).not.toHaveBeenCalled();
  });

  it("ends every token once its tenant is disabled, and resumes when re-enabled", async () => {
    const { token } = await mint(acme.production, boundKey);
    try {
      await updateEmbedTenant(acme.production.id, northwindId, { enabled: false });
      const disabled = await call(acme.production, { authorization: `Bearer ${token}` });
      expect(disabled.status).toBe(403);
      expect((await mint(acme.production, boundKey)).response.status).toBe(403);
    } finally {
      await updateEmbedTenant(acme.production.id, northwindId, { enabled: true });
    }
    expect((await call(acme.production, { authorization: `Bearer ${token}` })).status).toBe(200);
  });

  it("ends every token once its permission set is deleted", async () => {
    const temporary = await createEmbedPermissionSet(acme.production.id, {
      name: "temporary",
      label: "Temporary",
      datasets: { orders: { dimensions: "*", measures: "*" } },
      starterPrompts: [],
      allowExport: false,
      showQuery: true,
      modelTier: "standard",
      limits: { messagesPerUserPerDay: 50, messagesPerTenantPerDay: 1_000 },
    });
    const { token } = await mint(acme.production, boundKey, {
      subject: "u",
      tenantId: "northwind",
      permissionSet: "temporary",
    });
    await deleteEmbedPermissionSet(acme.production.id, temporary.id);
    expect((await call(acme.production, { authorization: `Bearer ${token}` })).status).toBe(403);
    expect(mocks.dispatchDatasetRequest).not.toHaveBeenCalled();
  });

  it("answers a dataset outside the permission set as if it were not published", async () => {
    const { token } = await mint(acme.production, boundKey, {
      subject: "u",
      tenantId: "northwind",
      permissionSet: "no-orders",
    });
    const response = await call(acme.production, { authorization: `Bearer ${token}` });
    expect(response.status).toBe(404);
    expect(mocks.dispatchDatasetRequest).not.toHaveBeenCalled();
  });

  it("never lets one project's registry or sets reach another's", async () => {
    expect(
      await updateEmbedTenant(globex.production.id, northwindId, { enabled: false }),
    ).toBeNull();
    const [row] = await db.select().from(embedTenants).where(eq(embedTenants.id, northwindId));
    expect(row?.enabled).toBe(true);
  });

  it("syncs tenants from the customer's backend within the credential's authority", async () => {
    const synced = await sync(acme.production, trustedKey, [
      { id: "synced-1", name: "Synced one" },
      { id: "northwind", name: "Northwind Retail" },
    ]);
    expect(synced.status).toBe(200);
    expect(await synced.json()).toEqual({ created: 1, updated: 1 });
    expect(
      (await mint(acme.production, trustedKey, { subject: "u", tenantId: "synced-1" })).response
        .status,
    ).toBe(201);

    expect(
      (await sync(acme.production, boundKey, [{ id: "synced-2", name: "Not mine" }])).status,
    ).toBe(403);
    expect((await sync(globex.production, trustedKey, [{ id: "x", name: "x" }])).status).toBe(401);

    // A routine sync without `enabled` never re-enables a tenant an Admin disabled.
    await updateEmbedTenant(acme.production.id, northwindId, { enabled: false });
    try {
      const resync = await sync(acme.production, trustedKey, [
        { id: "northwind", name: "Northwind" },
      ]);
      expect(resync.status).toBe(200);
      const [kept] = await db.select().from(embedTenants).where(eq(embedTenants.id, northwindId));
      expect(kept?.enabled).toBe(false);
    } finally {
      await updateEmbedTenant(acme.production.id, northwindId, { enabled: true });
    }
  });
});

describe("browser dataset queries on the customer origin (real Postgres)", () => {
  const APP = "https://app.acme.test";
  async function browserCall(origin: string, authorization: string) {
    return customerPOST(
      new Request(`https://app.hypequery.test/api/customer-gateway/${DATASET_PATH.join("/")}`, {
        method: "POST",
        headers: {
          host: `${acme.production.endpointSlug}.hypequery.app`,
          origin,
          authorization,
          "content-type": "application/json",
        },
        body: JSON.stringify({ measures: ["revenue"] }),
      }),
      { params: Promise.resolve({ path: DATASET_PATH }) },
    );
  }

  it("runs a listed origin's end-user token as its own tenant, readable by that origin", async () => {
    await saveSettings(acme.production.id, [APP]);
    const minted = await mint(acme.production, boundKey, {
      subject: "user-17",
      tenantId: "northwind",
    });
    const response = await browserCall(APP, `Bearer ${minted.token}`);
    expect(response.status).toBe(200);
    expect(response.headers.get("access-control-allow-origin")).toBe(APP);
    expect(dispatched().tenantId).toBe("northwind");
  });

  it("refuses unlisted origins before running, and never gives gateway keys CORS", async () => {
    const minted = await mint(acme.production, boundKey, {
      subject: "user-17",
      tenantId: "northwind",
    });
    const refused = await browserCall("https://evil.example", `Bearer ${minted.token}`);
    expect(refused.status).toBe(403);
    expect(mocks.dispatchDatasetRequest).not.toHaveBeenCalled();

    const keyed = await browserCall(APP, `Bearer ${trustedKey}`);
    expect(keyed.headers.get("access-control-allow-origin")).toBeNull();
  });
});

describe("MCP as an end user (real Postgres)", () => {
  const mcpRequest = (project: SeededProject, token: string, tenant?: string) =>
    new Request(`https://app.hypequery.test/api/gateway/${project.protocolName}/mcp`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        ...(tenant === undefined ? {} : { "x-hypequery-tenant-id": tenant }),
      },
    });

  it("binds the token's tenant and permission set, and only for its own project", async () => {
    const { token } = await mint(acme.production, boundKey, {
      subject: "user-17",
      tenantId: "northwind",
      constraints: CONSTRAINTS,
    });
    // A header naming another tenant is refused, never followed.
    expect(
      await authorizeMcpRequest(
        mcpRequest(acme.production, token, "contoso"),
        acme.production.target,
      ),
    ).toMatchObject({
      ok: false,
      reason: "tenant-forbidden",
      refusal: { code: "HQ_CLOUD_ACCESS_TENANT_HEADER_MISMATCH" },
    });
    const outcome = await authorizeMcpRequest(
      mcpRequest(acme.production, token),
      acme.production.target,
    );
    expect(outcome).toMatchObject({
      ok: true,
      context: {
        projectId: acme.production.id,
        tenantId: "northwind",
        endUser: {
          subject: "user-17",
          permission: { orders: { dimensions: "*", measures: "*" } },
          constraints: CONSTRAINTS,
        },
      },
    });
    expect(
      (await authorizeMcpRequest(mcpRequest(acme.staging, token), acme.staging.target)).ok,
    ).toBe(false);
    expect(
      (await authorizeMcpRequest(mcpRequest(globex.production, token), globex.production.target))
        .ok,
    ).toBe(false);
  });

  it("stops at once when the tenant is disabled", async () => {
    const { token } = await mint(acme.production, boundKey, {
      subject: "u",
      tenantId: "northwind",
    });
    await updateEmbedTenant(acme.production.id, northwindId, { enabled: false });
    try {
      expect(
        await authorizeMcpRequest(mcpRequest(acme.production, token), acme.production.target),
      ).toMatchObject({
        ok: false,
        reason: "tenant-forbidden",
        refusal: { code: "HQ_CLOUD_ACCESS_TENANT_DISABLED" },
      });
    } finally {
      await updateEmbedTenant(acme.production.id, northwindId, { enabled: true });
    }
  });

  it("offers only the fields the permission set shows", async () => {
    const narrow = await createEmbedPermissionSet(acme.production.id, {
      name: "revenue-only",
      label: "Revenue only",
      datasets: { orders: { dimensions: [], measures: ["revenue"] } },
      starterPrompts: [],
      allowExport: false,
      showQuery: true,
      modelTier: "standard",
      limits: { messagesPerUserPerDay: 50, messagesPerTenantPerDay: 1_000 },
    });
    try {
      const { token } = await mint(acme.production, boundKey, {
        subject: "u",
        tenantId: "northwind",
        permissionSet: "revenue-only",
      });
      const outcome = await authorizeMcpRequest(
        mcpRequest(acme.production, token),
        acme.production.target,
      );
      if (!outcome.ok) throw new Error(outcome.reason);
      const snapshot = await readActiveDeploymentContract(acme.production.target);
      if (!snapshot) throw new Error("no active contract");
      const discovery = createAuthorizedDiscoveryExecutor(
        {
          activationRevision: snapshot.activationRevision,
          releaseIdentity: snapshot.releaseIdentity,
          deployment: snapshot.deployment,
        },
        outcome.context,
      );
      const schema = await discovery.callTool("get_dataset_schema", { dataset: "orders" });
      const text = schema.content[0]?.type === "text" ? schema.content[0].text : "";
      expect(text).toContain("revenue");
      expect(text).not.toContain("status");
    } finally {
      await deleteEmbedPermissionSet(acme.production.id, narrow.id);
    }
  });

  it("reads a set covering every dataset as the live release's published datasets", async () => {
    const everything = await createEmbedPermissionSet(acme.production.id, {
      name: "everything",
      label: "Every published dataset",
      datasets: "*",
      starterPrompts: [],
      allowExport: false,
      showQuery: true,
      modelTier: "standard",
      limits: { messagesPerUserPerDay: 50, messagesPerTenantPerDay: 1_000 },
    });
    try {
      const { token } = await mint(acme.production, boundKey, {
        subject: "u",
        tenantId: "northwind",
        permissionSet: "everything",
      });
      const outcome = await authorizeMcpRequest(
        mcpRequest(acme.production, token),
        acme.production.target,
      );
      expect(outcome).toMatchObject({
        ok: true,
        context: { endUser: { permission: { orders: { dimensions: "*", measures: "*" } } } },
      });
      // REST reaches the published dataset through it too.
      expect((await call(acme.production, { authorization: `Bearer ${token}` })).status).toBe(200);
    } finally {
      await deleteEmbedPermissionSet(acme.production.id, everything.id);
    }
  });

  it("gives each end user their own MCP sessions under one credential", async () => {
    const context = async (subject: string) => {
      const { token } = await mint(acme.production, boundKey, { subject, tenantId: "northwind" });
      const outcome = await authorizeMcpRequest(
        mcpRequest(acme.production, token),
        acme.production.target,
      );
      if (!outcome.ok) throw new Error(outcome.reason);
      return outcome.context;
    };
    const alice = await context("alice");
    const bob = await context("bob");
    const session = await openMcpSession(alice);
    expect((await readMcpSession(session.id, alice)).ok).toBe(true);
    // Another end user can't use it, and can't tell it exists.
    expect((await readMcpSession(session.id, bob)).ok).toBe(false);
    // Nor can another customer's user who happens to share the subject.
    const { token } = await mint(acme.production, boundKey, {
      subject: "alice",
      tenantId: "contoso",
    });
    const otherAlice = await authorizeMcpRequest(
      mcpRequest(acme.production, token),
      acme.production.target,
    );
    if (!otherAlice.ok) throw new Error(otherAlice.reason);
    expect((await readMcpSession(session.id, otherAlice.context)).ok).toBe(false);
  });
});

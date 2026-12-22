import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The public REST gateway, end to end against a real Postgres.
 *
 * Credential lookup, target access, the active contract and the request log
 * are all real. Only the two edges that would leave the process are stubbed:
 * the remote executor, whose invocation is what these tests inspect, and the
 * Better Auth session lookup, which stands in for a signed-in browser.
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

import { POST } from "@/app/api/gateway/[project]/execute/[...path]/route";
import { db } from "@/db";
import { gatewayCredentials, gatewayRequestLogs } from "@/db/schema";
import { createEmbedTenant, deleteEmbedTenant, updateEmbedTenant } from "@/lib/embed-access/store";
import { createGatewayCredential } from "@/lib/gateway-credentials/store";
import {
  addMember,
  purgeIsolationRows,
  seedOrganisation,
  seedUser,
  type SeededProject,
  type SeededOrganisation,
} from "./fixtures";

const DATASET_PATH = ["api", "analytics", "datasets", "orders", "query"];

let acme: SeededOrganisation;
let globex: SeededOrganisation;
let acmeKey: string;
let boundKey: string;
let boundCredentialId: string;

beforeAll(async () => {
  await purgeIsolationRows();
  acme = await seedOrganisation("acme");
  globex = await seedOrganisation("globex");
  acmeKey = (
    await createGatewayCredential({
      projectId: acme.production.id,
      createdByUserId: acme.ownerId,
      label: "isolation",
      roles: ["analyst"],
      scopes: [],
    })
  ).token;
  const boundCredential = await createGatewayCredential({
    projectId: acme.production.id,
    createdByUserId: acme.ownerId,
    label: "bound tenant",
    roles: ["analyst"],
    scopes: [],
    tenantAuthority: { kind: "bound", tenants: ["customer-42"] },
  });
  boundKey = boundCredential.token;
  boundCredentialId = boundCredential.id;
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
      params: Promise.resolve({ project: project.protocolName, path: DATASET_PATH }),
    },
  );
}

function dispatched() {
  expect(mocks.dispatchDatasetRequest).toHaveBeenCalledTimes(1);
  return mocks.dispatchDatasetRequest.mock.calls[0]?.[0] as {
    projectId: string;
    activationRevision: string;
    principal: { subject: string; roles: readonly string[] } | null;
    tenantId: string | undefined;
    dataset: { source: string };
  };
}

async function logFor(response: Response) {
  const requestId = response.headers.get("x-hypequery-request-id");
  expect(requestId).toBeTruthy();
  const rows = await db
    .select()
    .from(gatewayRequestLogs)
    .where(eq(gatewayRequestLogs.requestId, requestId ?? ""));
  return rows[0];
}

describe("REST gateway isolation (real Postgres)", () => {
  it("executes an organisation's key against its own contract, logged to its own project", async () => {
    const response = await call(acme.production, {
      authorization: `Bearer ${acmeKey}`,
      "x-hypequery-tenant-id": "customer-42",
    });

    expect(response.status).toBe(200);
    const sent = dispatched();
    expect(sent.projectId).toBe(acme.production.id);
    expect(sent.activationRevision).toBe(acme.production.revision);
    expect(sent.dataset.source).toBe(acme.production.table);
    expect(sent.tenantId).toBe("customer-42");

    const log = await logFor(response);
    expect(log).toMatchObject({
      projectId: acme.production.id,
      actorKind: "credential",
      tenantId: "customer-42",
    });
  });

  it.each([
    ["a sibling project split from the same former project", () => acme.staging],
    ["the same organisation's unrelated project", () => acme.other],
    ["another organisation", () => globex.production],
  ])("refuses an organisation's key at %s before anything executes", async (_, elsewhere) => {
    const response = await call(elsewhere(), {
      authorization: `Bearer ${acmeKey}`,
      "x-hypequery-tenant-id": "customer-42",
    });

    expect(response.status).toBe(401);
    expect(mocks.dispatchDatasetRequest).not.toHaveBeenCalled();
  });

  it("refuses a malformed tenant header instead of forwarding it", async () => {
    for (const tenant of ["", " ", "a/b", "tenant' OR '1'='1", "x".repeat(129)]) {
      const response = await call(acme.production, {
        authorization: `Bearer ${acmeKey}`,
        "x-hypequery-tenant-id": tenant,
      });
      expect(response.status).toBe(400);
    }
    expect(mocks.dispatchDatasetRequest).not.toHaveBeenCalled();
  });

  it("forwards no tenant from a browser session unless the request names one", async () => {
    mocks.getSession.mockResolvedValue({ user: { id: acme.ownerId } });

    const response = await call(acme.production, { "sec-fetch-site": "same-origin" });

    expect(response.status).toBe(200);
    const sent = dispatched();
    expect(sent.tenantId).toBeUndefined();
    expect(sent.principal).toEqual({ subject: acme.ownerId, roles: ["owner"], scopes: [] });
  });

  it("lets only members who manage API keys test as a customer from a session", async () => {
    mocks.getSession.mockResolvedValue({ user: { id: acme.ownerId } });
    const headers = { "sec-fetch-site": "same-origin", "x-hypequery-tenant-id": "customer-42" };

    // They could mint a key naming any customer, so the session may name one too.
    const allowed = await call(acme.production, headers);
    expect(allowed.status).toBe(200);
    expect(dispatched().tenantId).toBe("customer-42");

    const developer = await seedUser("acme-developer");
    await addMember(acme.organizationId, developer, "member");
    mocks.dispatchDatasetRequest.mockClear();
    mocks.getSession.mockResolvedValue({ user: { id: developer } });
    const refused = await call(acme.production, headers);
    expect(refused.status).toBe(403);
    expect((await refused.json()).error.code).toBe("HQ_CLOUD_GATEWAY_TENANT_FORBIDDEN");
    expect(mocks.dispatchDatasetRequest).not.toHaveBeenCalled();
  });

  it("answers a signed-in user of another organisation as if the target did not exist", async () => {
    mocks.getSession.mockResolvedValue({ user: { id: acme.ownerId } });

    const response = await call(globex.production, { "sec-fetch-site": "same-origin" });

    expect(response.status).toBe(404);
    expect(mocks.dispatchDatasetRequest).not.toHaveBeenCalled();
  });

  it("refuses a cross-site request that carries only a session cookie", async () => {
    mocks.getSession.mockResolvedValue({ user: { id: acme.ownerId } });

    const response = await call(acme.production, { "sec-fetch-site": "cross-site" });

    expect(response.status).toBe(403);
    expect(mocks.getSession).not.toHaveBeenCalled();
    expect(mocks.dispatchDatasetRequest).not.toHaveBeenCalled();
  });

  it("lets an explicitly trusted backend assert a tenant in its project", async () => {
    const response = await call(acme.production, {
      authorization: `Bearer ${acmeKey}`,
      "x-hypequery-tenant-id": "a-tenant-this-key-was-never-issued-for",
    });

    expect(response.status).toBe(200);
    expect(dispatched().tenantId).toBe("a-tenant-this-key-was-never-issued-for");
  });

  it("derives a bound tenant without a header and refuses a forged header", async () => {
    const sameTenant = await call(acme.production, { authorization: `Bearer ${boundKey}` });
    expect(sameTenant.status).toBe(200);
    expect(dispatched().tenantId).toBe("customer-42");

    mocks.dispatchDatasetRequest.mockClear();
    const forged = await call(acme.production, {
      authorization: `Bearer ${boundKey}`,
      "x-hypequery-tenant-id": "customer-43",
    });
    expect(forged.status).toBe(403);
    expect(mocks.dispatchDatasetRequest).not.toHaveBeenCalled();
  });

  it("closes a disabled or removed customer to API keys, and an unregistered one stays open", async () => {
    const headers = {
      authorization: `Bearer ${acmeKey}`,
      "x-hypequery-tenant-id": "customer-77",
    };
    // Never registered: a key may name it.
    expect((await call(acme.production, headers)).status).toBe(200);

    const customer = await createEmbedTenant(acme.production.id, {
      tenantKey: "customer-77",
      displayName: "Customer 77",
      enabled: true,
    });
    expect((await call(acme.production, headers)).status).toBe(200);

    await updateEmbedTenant(acme.production.id, customer.id, { enabled: false });
    mocks.dispatchDatasetRequest.mockClear();
    const disabled = await call(acme.production, headers);
    expect(disabled.status).toBe(403);
    expect(await disabled.json()).toMatchObject({
      error: { code: "HQ_CLOUD_GATEWAY_TENANT_FORBIDDEN" },
    });
    expect(mocks.dispatchDatasetRequest).not.toHaveBeenCalled();
    // The project's own history says why; the caller only sees the 403.
    const refusals = await db
      .select({ failureCode: gatewayRequestLogs.failureCode })
      .from(gatewayRequestLogs)
      .where(
        and(
          eq(gatewayRequestLogs.projectId, acme.production.id),
          eq(gatewayRequestLogs.failureCode, "HQ_CLOUD_ACCESS_TENANT_DISABLED"),
        ),
      );
    expect(refusals).toHaveLength(1);

    // The same key in another customer's name is untouched.
    expect(
      (await call(acme.production, { ...headers, "x-hypequery-tenant-id": "customer-42" })).status,
    ).toBe(200);

    await updateEmbedTenant(acme.production.id, customer.id, { enabled: true });
    expect((await call(acme.production, headers)).status).toBe(200);

    await deleteEmbedTenant(acme.production.id, customer.id);
    expect((await call(acme.production, headers)).status).toBe(403);
  });

  it("rechecks a changed allowlist and then revocation on every request", async () => {
    await db
      .update(gatewayCredentials)
      .set({ tenantAuthority: { kind: "bound", tenants: ["customer-43", "customer-44"] } })
      .where(eq(gatewayCredentials.id, boundCredentialId));
    try {
      const oldTenant = await call(acme.production, {
        authorization: `Bearer ${boundKey}`,
        "x-hypequery-tenant-id": "customer-42",
      });
      expect(oldTenant.status).toBe(403);
      expect(mocks.dispatchDatasetRequest).not.toHaveBeenCalled();

      const ambiguous = await call(acme.production, { authorization: `Bearer ${boundKey}` });
      expect(ambiguous.status).toBe(403);

      const selected = await call(acme.production, {
        authorization: `Bearer ${boundKey}`,
        "x-hypequery-tenant-id": "customer-44",
      });
      expect(selected.status).toBe(200);
      expect(dispatched().tenantId).toBe("customer-44");

      await db
        .update(gatewayCredentials)
        .set({ revokedAt: new Date() })
        .where(eq(gatewayCredentials.id, boundCredentialId));
      mocks.dispatchDatasetRequest.mockClear();
      const revoked = await call(acme.production, {
        authorization: `Bearer ${boundKey}`,
        "x-hypequery-tenant-id": "customer-44",
      });
      expect(revoked.status).toBe(401);
      expect(mocks.dispatchDatasetRequest).not.toHaveBeenCalled();
    } finally {
      await db
        .update(gatewayCredentials)
        .set({ tenantAuthority: { kind: "bound", tenants: ["customer-42"] }, revokedAt: null })
        .where(eq(gatewayCredentials.id, boundCredentialId));
    }
  });
});

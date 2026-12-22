import { createHash, randomBytes } from "node:crypto";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { ProtocolDeploymentContractAnyVersion } from "@hypequery/protocol";

/**
 * `customerAccess.prove` end to end from the two credentials that
 * aren't a browser session: the connector's OAuth token and a management
 * token on `/v1`. The no-customer step runs as the member's principal on the
 * data path, so neither needs a session to replay. Real Postgres, the real
 * Better Auth provider, connector, `/v1` adapter and both gateway paths; the
 * executor is stubbed to enforce the tenant the way the data plane does.
 */

const mocks = vi.hoisted(() => ({ dispatchDatasetRequest: vi.fn() }));

vi.mock("@/lib/gateway/dataset-dispatch", () => ({
  dispatchDatasetRequest: mocks.dispatchDatasetRequest,
}));
// The fixtures publish `orders` unscoped; here the live release scopes it.
vi.mock("@/lib/control-plane/active-contract", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/control-plane/active-contract")>();
  const scope = (deployment: ProtocolDeploymentContractAnyVersion) =>
    ({
      ...deployment,
      datasets: deployment.datasets.map((dataset) => ({
        ...dataset,
        tenant: { kind: "required", field: "tenant_id" },
      })),
    }) as unknown as ProtocolDeploymentContractAnyVersion;
  return {
    ...actual,
    readActiveDeploymentContract: async (
      ...args: Parameters<typeof actual.readActiveDeploymentContract>
    ) => {
      const active = await actual.readActiveDeploymentContract(...args);
      return active ? { ...active, deployment: scope(active.deployment) } : active;
    },
  };
});

import { auth } from "@/auth";
import { GET as authGet, POST as authPost } from "@/app/api/auth/[...all]/route";
import { POST as approve } from "@/app/api/oauth/connector/route";
import { db } from "@/db";
import * as schema from "@/db/schema";
import { saveCustomerAccessMode } from "@/lib/customer-access/store";
import { handleConnectorRequest } from "@/lib/connector/route";
import { createEmbedPermissionSet } from "@/lib/embed-access/store";
import { createGatewayCredential } from "@/lib/gateway-credentials/store";
import { createManagementToken } from "@/lib/management-tokens/store";
import { handleOperationRequest } from "@/lib/operations/http";
import { addMember, purgeIsolationRows, seedOrganisation, seedUser } from "./fixtures";

const origin = "http://localhost:3000";
const resource = `${origin}/mcp`;
const redirectUri = "http://127.0.0.1:49233/callback";
const login = betterAuth({
  baseURL: origin,
  secret: "isolation-suite-secret-not-for-production",
  database: drizzleAdapter(db, { provider: "pg", schema }),
  emailAndPassword: { enabled: true },
});

let acme: Awaited<ReturnType<typeof seedOrganisation>>;
let globex: Awaited<ReturnType<typeof seedOrganisation>>;
let developer: string;
const clientIds: string[] = [];

/** A member signed in to the connector's OAuth provider, active in `organizationId`. */
async function signUp(organizationId: string, role: string) {
  const response = await login.handler(
    new Request(`${origin}/api/auth/sign-up/email`, {
      method: "POST",
      headers: { "content-type": "application/json", origin },
      body: JSON.stringify({
        name: `Prove ${role}`,
        email: `iso-prove-${crypto.randomUUID()}@example.test`,
        password: "probe-password-123456",
      }),
    }),
  );
  expect(response.status).toBe(200);
  const userId = ((await response.json()) as { user: { id: string } }).user.id;
  const cookie = response.headers.get("set-cookie")!.split(";")[0]!;
  await addMember(organizationId, userId, role);
  const active = await auth.handler(
    new Request(`${origin}/api/auth/organization/set-active`, {
      method: "POST",
      headers: { cookie, origin, "content-type": "application/json" },
      body: JSON.stringify({ organizationId }),
    }),
  );
  expect(active.status, await active.clone().text()).toBe(200);
  return { userId, cookie };
}

/** Connects an MCP client to the connector as the signed-in member, with these scopes. */
async function connect(cookie: string, scope: string) {
  const registration = await authPost(
    new Request(`${origin}/api/auth/oauth2/register`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        client_name: "Prove isolation client",
        redirect_uris: [redirectUri],
        token_endpoint_auth_method: "none",
        grant_types: ["authorization_code"],
        response_types: ["code"],
        resources: [resource],
      }),
    }),
  );
  expect(registration.status, await registration.clone().text()).toBe(201);
  const { client_id: clientId } = (await registration.json()) as { client_id: string };
  clientIds.push(clientId);

  const verifier = randomBytes(32).toString("base64url");
  const url = new URL(`${origin}/api/auth/oauth2/authorize`);
  for (const [key, value] of Object.entries({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: "code",
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    code_challenge_method: "S256",
    resource,
    scope,
    state: "prove-test",
  })) {
    url.searchParams.set(key, value);
  }
  const start = await authGet(new Request(url, { headers: { cookie } }));
  expect(start.status, await start.clone().text()).toBe(302);
  const oauthQuery = new URL(start.headers.get("location")!, origin).search.slice(1);
  const approved = await approve(
    new Request(`${origin}/api/oauth/connector`, {
      method: "POST",
      headers: { cookie, origin, "content-type": "application/json" },
      body: JSON.stringify({ oauthQuery, accept: true }),
    }),
  );
  expect(approved.status, await approved.clone().text()).toBe(200);
  const code = new URL(
    ((await approved.json()) as { redirectTo: string }).redirectTo,
  ).searchParams.get("code")!;
  const token = await auth.handler(
    new Request(`${origin}/api/auth/oauth2/token`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        client_id: clientId,
        redirect_uri: redirectUri,
        code,
        code_verifier: verifier,
        resource,
      }),
    }),
  );
  expect(token.status, await token.clone().text()).toBe(200);
  return ((await token.json()) as { access_token: string }).access_token;
}

async function rpc(accessToken: string, method: string, params: unknown = {}) {
  const response = await handleConnectorRequest(
    new Request(resource, {
      method: "POST",
      headers: {
        authorization: `Bearer ${accessToken}`,
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "mcp-protocol-version": "2025-06-18",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    }),
  );
  expect(response.status).toBe(200);
  return ((await response.json()) as { result: Record<string, unknown> }).result;
}

function v1(token: string, path: string, body: unknown) {
  const url = new URL(`${origin}/v1/${path}`);
  return handleOperationRequest(
    new Request(url, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
    url.pathname.slice("/v1/".length).split("/"),
  );
}

const proveArgs = { project: "analytics", tenantId: "northwind", origin: null };

function dispatched() {
  return mocks.dispatchDatasetRequest.mock.calls.map(
    ([call]) =>
      call as {
        tenantId: string | undefined;
        projectId: string;
        principal: { subject: string; roles: string[] } | null;
      },
  );
}

/** The proof's two queries: as the customer, then as the member with no tenant. */
function expectProvedAs(userId: string, projectId: string) {
  const [scoped, unscoped] = dispatched();
  expect(dispatched()).toHaveLength(2);
  expect(scoped).toMatchObject({ tenantId: "northwind", projectId });
  expect(unscoped).toMatchObject({
    tenantId: undefined,
    projectId,
    principal: { subject: userId, roles: ["admin"] },
  });
}

beforeAll(async () => {
  await purgeIsolationRows();
  acme = await seedOrganisation("prove");
  globex = await seedOrganisation("prove-globex");
  developer = await seedUser("prove-developer");
  await addMember(acme.organizationId, developer, "member");
  // Minted access on acme's analytics project: a server key and every dataset.
  const key = await createGatewayCredential({
    projectId: acme.production.id,
    createdByUserId: acme.ownerId,
    label: "Token minting (Customers)",
    roles: [],
    scopes: [],
  });
  await createEmbedPermissionSet(acme.production.id, {
    name: "all-datasets",
    label: "All datasets",
    datasets: "*",
    starterPrompts: [],
    allowExport: false,
    showQuery: true,
    modelTier: "standard",
    limits: { messagesPerUserPerDay: 50, messagesPerTenantPerDay: 1_000 },
  });
  await saveCustomerAccessMode(acme.production.id, {
    mode: "minted",
    userId: acme.ownerId,
    credentialId: key.id,
  });
  await authGet(new Request(`${origin}/api/auth/.well-known/oauth-authorization-server`));
});

afterAll(async () => {
  for (const clientId of clientIds) {
    await db.delete(schema.mcpOAuthClient).where(eq(schema.mcpOAuthClient.clientId, clientId));
  }
  await purgeIsolationRows();
});

beforeEach(() => {
  mocks.dispatchDatasetRequest.mockReset();
  // The data plane's rule for a scoped dataset: no tenant, no rows.
  mocks.dispatchDatasetRequest.mockImplementation(async ({ tenantId }) =>
    tenantId === undefined
      ? Response.json(
          {
            error: {
              type: "VALIDATION_ERROR",
              message: "A tenant is required for this dataset.",
              details: { category: "tenant-required", code: "HQ_SEMANTIC_TENANT_REQUIRED" },
            },
          },
          { status: 400 },
        )
      : Response.json({ data: [{ status: "paid" }], meta: { rowCount: 1 } }),
  );
});

describe("customerAccess.prove as the member's principal (real Postgres)", () => {
  it("passes end to end from the connector's OAuth token", async () => {
    const admin = await signUp(acme.organizationId, "admin");
    const token = await connect(admin.cookie, "manage:write");

    const listed = (await rpc(token, "tools/list")) as { tools: { name: string }[] };
    expect(listed.tools.map((tool) => tool.name)).toContain("customer_access_prove");

    const called = (await rpc(token, "tools/call", {
      name: "customer_access_prove",
      arguments: proveArgs,
    })) as { isError?: boolean; structuredContent: { result: Record<string, unknown> } };
    expect(called.isError).toBeFalsy();
    expect(called.structuredContent.result).toMatchObject({
      ok: true,
      tenantId: "northwind",
      rowCount: 1,
      via: "minted",
      noTenant: { status: 400, message: "A tenant is required for this dataset." },
    });
    expectProvedAs(admin.userId, acme.production.id);
  });

  it("passes end to end on /v1 with a management token", async () => {
    const issued = await createManagementToken({
      userId: acme.ownerId,
      organizationId: acme.organizationId,
      label: "isolation",
      createdVia: "cli",
      capabilities: ["credentials:manage"],
    });
    const response = await v1(issued.token, "projects/analytics/customers/access/prove", {
      tenantId: "northwind",
      origin: null,
    });
    expect(response.status, await response.clone().text()).toBe(200);
    expect(((await response.json()) as { result: unknown }).result).toMatchObject({
      ok: true,
      tenantId: "northwind",
      noTenant: { status: 400 },
    });
    // The owner's live role is the data path's principal, not the token.
    const [, unscoped] = dispatched();
    expect(unscoped).toMatchObject({
      tenantId: undefined,
      principal: { subject: acme.ownerId, roles: ["owner"] },
    });
  });

  it("refuses a member whose role or token lacks the capability, before any query", async () => {
    // A Developer's connector client is never offered the tool.
    const dev = await signUp(acme.organizationId, "member");
    const devToken = await connect(dev.cookie, "manage:write");
    const listed = (await rpc(devToken, "tools/list")) as { tools: { name: string }[] };
    expect(listed.tools.map((tool) => tool.name)).not.toContain("customer_access_prove");
    const called = (await rpc(devToken, "tools/call", {
      name: "customer_access_prove",
      arguments: proveArgs,
    })) as { isError?: boolean };
    expect(called.isError).toBe(true);

    // A Developer's management token is refused on /v1.
    const devIssued = await createManagementToken({
      userId: developer,
      organizationId: acme.organizationId,
      label: "isolation",
      createdVia: "cli",
    });
    const forbidden = await v1(devIssued.token, "projects/analytics/customers/access/prove", {
      tenantId: "northwind",
    });
    expect(forbidden.status).toBe(403);
    expect(((await forbidden.json()) as { error: { code: string } }).error.code).toBe("FORBIDDEN");

    // An Owner's token capped below the capability is refused too.
    const capped = await createManagementToken({
      userId: acme.ownerId,
      organizationId: acme.organizationId,
      label: "isolation",
      createdVia: "cli",
      capabilities: ["workspace:view"],
    });
    expect(
      (await v1(capped.token, "projects/analytics/customers/access/prove", proveArgs)).status,
    ).toBe(403);

    expect(mocks.dispatchDatasetRequest).not.toHaveBeenCalled();
  });

  it("never reaches another organisation's project", async () => {
    const issued = await createManagementToken({
      userId: globex.ownerId,
      organizationId: globex.organizationId,
      label: "isolation",
      createdVia: "cli",
    });
    // globex has its own "analytics", with no customer access set up: never acme's.
    const response = await v1(issued.token, "projects/analytics/customers/access/prove", {
      tenantId: "northwind",
    });
    expect(response.status).toBe(200);
    expect(((await response.json()) as { result: unknown }).result).toMatchObject({
      ok: false,
      failure: { code: "access-not-chosen" },
    });
    expect(mocks.dispatchDatasetRequest).not.toHaveBeenCalled();
  });
});

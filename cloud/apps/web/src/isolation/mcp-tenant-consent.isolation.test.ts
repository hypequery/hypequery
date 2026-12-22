import { createHash, randomBytes } from "node:crypto";
import { buildProtocolDatasetContract, dataset, dimension, measure } from "@hypequery/datasets";
import type { ProtocolDeploymentContract } from "@hypequery/protocol";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { auth } from "@/auth";
import { GET as authGet, POST as authPost } from "@/app/api/auth/[...all]/route";
import { POST as approve } from "@/app/api/oauth/authorize/route";
import { POST as searchTenants } from "@/app/api/oauth/authorize/tenants/route";
import { db } from "@/db";
import * as schema from "@/db/schema";
import { readActiveDeploymentContract } from "@/lib/control-plane/active-contract";
import { createEmbedTenant } from "@/lib/embed-access/store";
import { authorizeMcpRequest, type McpPrincipalContext } from "@/lib/mcp/authorization";
import { createAuthorizedDiscoveryExecutor } from "@/lib/mcp-catalog/discovery";
import { addMember, purgeIsolationRows, seedOrganisation } from "./fixtures";

/**
 * MCP OAuth consent picks customers from the registry, or none. Real
 * Postgres and the real Better Auth provider; the member signs in with a
 * throwaway email-and-password instance over the same tables.
 */

const origin = "http://localhost:3000";
const redirectUri = "http://127.0.0.1:49232/callback";
const login = betterAuth({
  baseURL: origin,
  secret: "isolation-suite-secret-not-for-production",
  database: drizzleAdapter(db, { provider: "pg", schema }),
  emailAndPassword: { enabled: true },
});

let organization: Awaited<ReturnType<typeof seedOrganisation>>;
let cookie: string;
const clientIds: string[] = [];
let resource: string;

beforeAll(async () => {
  await purgeIsolationRows();
  organization = await seedOrganisation("mcp-consent");
  for (const [tenantKey, displayName, enabled] of [
    ["northwind", "Northwind Traders", true],
    ["contoso", "Contoso", true],
    ["initech", "Initech", false],
  ] as const) {
    await createEmbedTenant(organization.production.id, { tenantKey, displayName, enabled });
  }
  // Registered in a sibling project only.
  await createEmbedTenant(organization.staging.id, {
    tenantKey: "umbrella",
    displayName: "Umbrella",
    enabled: true,
  });

  const signUp = await login.handler(
    new Request(`${origin}/api/auth/sign-up/email`, {
      method: "POST",
      headers: { "content-type": "application/json", origin },
      body: JSON.stringify({
        name: "Consent approver",
        email: `iso-consent-${crypto.randomUUID()}@example.test`,
        password: "probe-password-123456",
      }),
    }),
  );
  expect(signUp.status).toBe(200);
  const userId = ((await signUp.json()) as { user: { id: string } }).user.id;
  cookie = signUp.headers.get("set-cookie")!.split(";")[0]!;
  await addMember(organization.organizationId, userId, "admin");
  // Better Auth publishes its metadata before it registers clients.
  await authGet(new Request(`${origin}/api/auth/.well-known/oauth-authorization-server`));

  resource = `${origin}/api/gateway/${organization.production.protocolName}/mcp`;
});

afterAll(async () => {
  for (const clientId of clientIds) {
    await db.delete(schema.mcpOAuthClient).where(eq(schema.mcpOAuthClient.clientId, clientId));
  }
  await purgeIsolationRows();
});

/** A fresh client each time, so Better Auth never skips consent for a remembered one. */
async function registerClient() {
  const registration = await authPost(
    new Request(`${origin}/api/auth/oauth2/register`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        client_name: "Consent isolation client",
        redirect_uris: [redirectUri],
        token_endpoint_auth_method: "none",
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
        resources: [resource],
      }),
    }),
  );
  expect(registration.status, await registration.clone().text()).toBe(201);
  const { client_id: clientId } = (await registration.json()) as { client_id: string };
  clientIds.push(clientId);
  return clientId;
}

/** Starts an authorization and returns the consent page's OAuth query and verifier. */
async function startConsent() {
  const clientId = await registerClient();
  const verifier = randomBytes(32).toString("base64url");
  const url = new URL(`${origin}/api/auth/oauth2/authorize`);
  for (const [key, value] of Object.entries({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: "code",
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    code_challenge_method: "S256",
    resource,
    scope: "mcp:invoke offline_access",
    state: "consent-test",
  })) {
    url.searchParams.set(key, value);
  }
  const start = await authGet(new Request(url, { headers: { cookie } }));
  expect(start.status).toBe(302);
  const oauthQuery = new URL(start.headers.get("location")!, origin).search.slice(1);
  return { oauthQuery, verifier, clientId };
}

function approval(oauthQuery: string, tenants: readonly string[]) {
  return approve(
    new Request(`${origin}/api/oauth/authorize`, {
      method: "POST",
      headers: { cookie, origin, "content-type": "application/json" },
      body: JSON.stringify({ oauthQuery, accept: true, roles: [], scopes: [], tenants }),
    }),
  );
}

/** Consents for `tenants` and returns the MCP principal its access token resolves to. */
async function connect(tenants: readonly string[]) {
  const { oauthQuery, verifier, clientId } = await startConsent();
  const approved = await approval(oauthQuery, tenants);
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

function mcp(accessToken: string, tenant?: string) {
  return authorizeMcpRequest(
    new Request(resource, {
      method: "POST",
      headers: {
        authorization: `Bearer ${accessToken}`,
        ...(tenant ? { "x-hypequery-tenant-id": tenant } : {}),
      },
    }),
    organization.production.target,
  );
}

/** The live contract plus a dataset split by customer. */
async function deploymentWithInvoices(): Promise<ProtocolDeploymentContract> {
  const snapshot = await readActiveDeploymentContract(organization.production.target);
  if (!snapshot) throw new Error("no active contract");
  const Invoices = dataset("invoices", {
    source: "analytics.invoices",
    tenantKey: "tenant_id",
    dimensions: {
      tenantId: dimension.string({ column: "tenant_id" }),
      amount: dimension.number(),
    },
    measures: { total: measure.sum("amount") },
  });
  const invoices = {
    ...buildProtocolDatasetContract(
      Invoices as never,
      {
        endpoint: {
          path: "/api/datasets/invoices/query",
          access: { kind: "public" },
          tenant: { kind: "required", mode: "auto-inject", column: "tenant_id" },
        },
      } as never,
    ),
  };
  delete (invoices as { metrics?: unknown }).metrics;
  return {
    ...snapshot.deployment,
    datasets: [...snapshot.deployment.datasets, invoices],
  } as ProtocolDeploymentContract;
}

async function listedDatasets(principal: McpPrincipalContext) {
  const discovery = createAuthorizedDiscoveryExecutor(
    {
      activationRevision: "a".repeat(64),
      releaseIdentity: "b".repeat(64),
      deployment: await deploymentWithInvoices(),
    },
    principal,
  );
  const listed = await discovery.callTool("list_datasets", {});
  return listed.content[0]?.type === "text" ? listed.content[0].text : "";
}

describe("MCP consent picks customers from the registry (real Postgres)", () => {
  it("searches only this project's enabled customers", async () => {
    const { oauthQuery } = await startConsent();
    const search = async (term: string) => {
      const response = await searchTenants(
        new Request(`${origin}/api/oauth/authorize/tenants`, {
          method: "POST",
          headers: { cookie, origin, "content-type": "application/json" },
          body: JSON.stringify({ oauthQuery, search: term }),
        }),
      );
      expect(response.status).toBe(200);
      return ((await response.json()) as { tenants: { tenantKey: string }[] }).tenants.map(
        (tenant) => tenant.tenantKey,
      );
    };
    expect(await search("")).toEqual(["contoso", "northwind"]);
    expect(await search("TRADERS")).toEqual(["northwind"]);
    expect(await search("%")).toEqual([]);
    expect(await search("umbrella")).toEqual([]);
    // Without the session, or from another site, nothing is listed.
    const anonymous = await searchTenants(
      new Request(`${origin}/api/oauth/authorize/tenants`, {
        method: "POST",
        headers: { origin, "content-type": "application/json" },
        body: JSON.stringify({ oauthQuery, search: "" }),
      }),
    );
    expect(anonymous.status).toBe(401);
    const crossSite = await searchTenants(
      new Request(`${origin}/api/oauth/authorize/tenants`, {
        method: "POST",
        headers: { cookie, origin: "https://evil.example", "content-type": "application/json" },
        body: JSON.stringify({ oauthQuery, search: "" }),
      }),
    );
    expect(crossSite.status).toBe(403);
  });

  it("refuses a customer that isn't registered and enabled here", async () => {
    for (const tenant of ["initech", "umbrella", "ghost"]) {
      const { oauthQuery } = await startConsent();
      expect((await approval(oauthQuery, [tenant])).status).toBe(400);
    }
  });

  it("gives a one-customer connection that customer only", async () => {
    const token = await connect(["northwind"]);
    const outcome = await mcp(token);
    if (!outcome.ok) throw new Error(outcome.reason);
    expect(outcome.context.tenantId).toBe("northwind");
    expect(outcome.context.tenantRemedy).toBeUndefined();
    expect(await mcp(token, "contoso")).toMatchObject({
      ok: false,
      reason: "tenant-forbidden",
      refusal: { code: "HQ_CLOUD_ACCESS_TENANT_NOT_ALLOWED" },
    });
    // The customer's datasets are offered, scoped to Northwind by the executor.
    expect(await listedDatasets(outcome.context)).toContain("invoices");
  });

  it("gives an internal connection only datasets without a customer key", async () => {
    const token = await connect([]);
    const outcome = await mcp(token);
    if (!outcome.ok) throw new Error(outcome.reason);
    expect(outcome.context.tenantId).toBeUndefined();
    // A tenant-required query says to reconnect and choose a customer.
    expect(outcome.context.tenantRemedy).toBe("consent");
    expect(await mcp(token, "northwind")).toMatchObject({
      ok: false,
      reason: "tenant-forbidden",
      refusal: { code: "HQ_CLOUD_ACCESS_TENANT_NOT_ALLOWED" },
    });
    const listed = await listedDatasets(outcome.context);
    expect(listed).toContain("orders");
    expect(listed).not.toContain("invoices");
  });
});

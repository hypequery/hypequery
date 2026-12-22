import { randomUUID } from "node:crypto";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from "jose";
import { createPrivateKey } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The access matrix (layer 1 of the connection test plan): every credential
 * the app accepts, presented to every service it serves, against a real
 * Postgres. Each cell says what must happen: the request runs as a named
 * customer (or none), or it's refused with a given status before anything
 * runs. The executor is stubbed at `dispatchDatasetRequest`, so a running
 * cell proves which customer the query would have run as.
 *
 * Cells whose right answer is still an open product decision are listed at
 * the end as todos, not asserted as correct.
 */

const idp = await generateKeyPair("RS256");
const jwks = { keys: [{ ...(await exportJWK(idp.publicKey)), kid: "idp-1", alg: "RS256" }] };

const mocks = vi.hoisted(() => ({
  dispatchDatasetRequest: vi.fn(),
  dispatchEventRequest: vi.fn(),
  getSession: vi.fn(),
  /** MCP OAuth tokens by value: what Better Auth's introspection would answer. */
  oauthGrants: new Map<string, unknown>(),
}));

vi.mock("@/auth", () => ({
  auth: {
    options: { baseURL: "https://app.hypequery.test" },
    api: {
      getSession: mocks.getSession,
      // The member connector introspects in-process. None of these tokens was
      // issued to it, so Better Auth answers as for any unknown token.
      oauth2Introspect: async () => Response.json({ active: false }),
    },
  },
}));
vi.mock("@/lib/gateway/dataset-dispatch", () => ({
  dispatchDatasetRequest: mocks.dispatchDatasetRequest,
}));
vi.mock("@/lib/gateway/event-dispatch", () => ({
  dispatchEventRequest: mocks.dispatchEventRequest,
}));
// Introspection itself is proven against a real sign-in in mcp-better-auth.isolation.test.ts;
// here a token stands for its grant, to see where such a token is (and isn't) accepted.
vi.mock("@/lib/mcp-oauth/provider-verification", () => ({
  authenticateMcpOAuthAccessToken: async (token: string) => mocks.oauthGrants.get(token) ?? null,
}));
vi.mock("@/lib/embed-jwt/jwks", () => ({
  embedJwksCache: () => createLocalJWKSet(jwks),
  checkJwks: async () => ({ keyCount: 1 }),
}));

import { POST as appRest } from "@/app/api/gateway/[project]/execute/[...path]/route";
import { POST as appEvents } from "@/app/api/gateway/[project]/events/[...path]/route";
import { POST as appMcp } from "@/app/api/gateway/[project]/mcp/route";
import { GET as appEmbedCatalog } from "@/app/api/gateway/[project]/embed/catalog/route";
import {
  GET as customerGET,
  POST as customerPOST,
} from "@/app/api/customer-gateway/[[...path]]/route";
import { GET as v1ProjectsGET } from "@/app/v1/projects/[[...path]]/route";
import { POST as memberMcp } from "@/app/mcp/route";
import { db } from "@/db";
import {
  embedJwtIssuers,
  embedOidcClients,
  embedSettings,
  gatewayCredentials,
  organizationGatewayLimits,
  tenantMcpGrants,
} from "@/db/schema";
import { eq } from "drizzle-orm";
import { serverEnvironment } from "@/lib/config/server-environment";
import { createDeploymentCredential } from "@/lib/deployment-credentials/store";
import { createEmbedPermissionSet, createEmbedTenant } from "@/lib/embed-access/store";
import { saveEmbedJwtIssuer } from "@/lib/embed-jwt/store";
import { saveAllowedOrigins } from "@/lib/embed-settings/store";
import { signEmbedToken } from "@/lib/embed-tokens/token";
import {
  createGatewayCredential,
  revokeGatewayCredentialById,
} from "@/lib/gateway-credentials/store";
import { createManagementToken } from "@/lib/management-tokens/store";
import { createSigningKey } from "@/lib/signing-keys/store";
import { signingKeyAudience } from "@/lib/signing-keys/verify";
import { issueTenantMcpTokens } from "@/lib/tenant-mcp/grant-store";
import {
  purgeIsolationRows,
  seedOrganisation,
  type SeededOrganisation,
  type SeededProject,
} from "./fixtures";

// ---------------------------------------------------------------------------
// The release: one dataset per access rule.

const DATASETS = {
  /** Per customer, any authenticated caller. */
  orders: { access: { kind: "authenticated", roles: [], scopes: [] }, perCustomer: true },
  /** The same for everyone, and public. */
  rates: { access: { kind: "public" }, perCustomer: false },
  /** Per customer, needs the role `finance`. */
  finance: { access: { kind: "authenticated", roles: ["finance"], scopes: [] }, perCustomer: true },
  /** Per customer, needs the scope `orders:read`. */
  scoped: {
    access: { kind: "authenticated", roles: [], scopes: ["orders:read"] },
    perCustomer: true,
  },
} as const;
type DatasetName = keyof typeof DATASETS;

function matrixContract(table: string) {
  return {
    kind: "hypequery-deployment",
    version: 2,
    datasets: Object.entries(DATASETS).map(([name, rule]) => {
      // Per customer: the dataset names its customer field; the endpoint injects the filter.
      const datasetTenant = rule.perCustomer
        ? { kind: "required", field: "org_id" }
        : { kind: "not-required" };
      const endpointTenant = rule.perCustomer
        ? { kind: "required", mode: "auto-inject", column: "org_id" }
        : { kind: "not-required" };
      return {
        name,
        source: table,
        tenant: datasetTenant,
        timeField: "shipped_at",
        dimensions: [
          {
            name: "shipped_at",
            type: "timestamp",
            source: { kind: "column", column: "shipped_at" },
            filterable: true,
            groupable: true,
          },
          {
            name: "org_id",
            type: "string",
            source: { kind: "column", column: "org_id" },
            filterable: true,
            groupable: false,
          },
          {
            name: "status",
            type: "string",
            source: { kind: "column", column: "status" },
            filterable: true,
            groupable: true,
          },
        ],
        measures: [{ name: "revenue", aggregation: "sum", field: "amount", filters: [] }],
        filters: [],
        relationships: [],
        endpoint: {
          access: rule.access,
          tenant: endpointTenant,
          path: `/api/analytics/datasets/${name}/query`,
        },
      };
    }),
  };
}

// ---------------------------------------------------------------------------
// Seeded world: acme (the matrix project), globex (another organisation).

const NORTHWIND = "northwind";
const CONTOSO = "contoso";
const ISSUER = "https://acme.eu.auth0.com/";
const AUDIENCE = "https://api.acme.example";
const APP_ORIGIN = "https://app.acme.example";
const limits = { messagesPerUserPerDay: 50, messagesPerTenantPerDay: 1_000 };

let acme: SeededOrganisation;
let globex: SeededOrganisation;
let project: SeededProject;

/** Every credential the matrix presents, by name. */
const credentials: Record<string, string> = {};

async function key(
  name: string,
  input: Partial<Parameters<typeof createGatewayCredential>[0]> & { projectId?: string },
) {
  const created = await createGatewayCredential({
    projectId: input.projectId ?? project.id,
    createdByUserId: acme.ownerId,
    label: name,
    roles: input.roles ?? [],
    scopes: input.scopes ?? ["mcp:invoke"],
    tenantAuthority: input.tenantAuthority ?? { kind: "trusted-server" },
    ...(input.expiresAt ? { expiresAt: input.expiresAt } : {}),
  });
  credentials[name] = created.token;
  return created;
}

beforeAll(async () => {
  // The matrix sends far more requests per customer in a minute than any limit allows;
  // limits have their own suites (tenant-limits), so they're lifted here.
  for (const name of [
    "HYPEQUERY_GATEWAY_TENANT_REQUESTS_PER_MINUTE",
    "HYPEQUERY_GATEWAY_TENANT_BURST",
    "HYPEQUERY_GATEWAY_USER_REQUESTS_PER_MINUTE",
    "HYPEQUERY_GATEWAY_USER_BURST",
    "HYPEQUERY_GATEWAY_TENANT_DAILY_EXECUTIONS",
    "HYPEQUERY_GATEWAY_USER_DAILY_EXECUTIONS",
  ])
    vi.stubEnv(name, "100000");
  await purgeIsolationRows();
  acme = await seedOrganisation("matrix", { productionContract: matrixContract });
  globex = await seedOrganisation("matrix-globex");
  project = acme.production;

  // Customer access: two registered customers, listed origins only.
  // The organisation's own rates, too: one generous override for the whole matrix.
  const lifted = { requestsPerMinute: 1_000_000, burst: 1_000_000 };
  await db.insert(organizationGatewayLimits).values({
    organizationId: acme.organizationId,
    plan: "beta",
    limits: {
      identity: { ...lifted, maxConcurrent: 1_000 },
      project: lifted,
      organization: { ...lifted, maxConcurrent: 1_000 },
    },
  });
  await saveAllowedOrigins(project.id, [APP_ORIGIN], 0, "listed");
  await db
    .update(embedSettings)
    .set({ tenantRequestsPerMinute: 1_000_000, tenantDailyExecutions: 1_000_000 })
    .where(eq(embedSettings.projectId, project.id));
  for (const tenantKey of [NORTHWIND, CONTOSO])
    await createEmbedTenant(project.id, { tenantKey, displayName: tenantKey, enabled: true });
  const everything = await createEmbedPermissionSet(project.id, {
    name: "everything",
    label: "Everything",
    datasets: "*",
    starterPrompts: [],
    allowExport: false,
    showQuery: true,
    modelTier: "standard",
    limits,
  });

  // API keys.
  const any = await key("key: any customer", {});
  await key("key: bound to northwind", {
    tenantAuthority: { kind: "bound", tenants: [NORTHWIND] },
  });
  await key("key: bound to two", {
    tenantAuthority: { kind: "bound", tenants: [NORTHWIND, CONTOSO] },
  });
  await key("key: no mcp scope", { scopes: [] });
  await key("key: expired", { expiresAt: new Date(Date.now() - 60_000) });
  const revoked = await key("key: revoked", {});
  await revokeGatewayCredentialById(revoked.id);
  await key("key: another org's", { projectId: globex.production.id });

  // End-user tokens, all for a northwind user.
  credentials["minted token"] = (
    await signEmbedToken(
      {
        credentialId: any.id,
        target: project.target,
        subject: "user-17",
        tenantId: NORTHWIND,
        permissionSetId: everything.id,
        constraints: [],
      },
      serverEnvironment().embedSigningKeys!,
      { ttlSeconds: 600 },
    )
  ).token;

  const issuerKey = await key("key: sign-in issuer", {});
  await saveEmbedJwtIssuer(
    project.id,
    {
      credentialId: issuerKey.id,
      roles: [],
      scopes: [],
      issuer: ISSUER,
      audience: AUDIENCE,
      jwksUri: "https://acme.eu.auth0.com/.well-known/jwks.json",
      algorithms: ["RS256"],
      subjectClaim: "sub",
      tenantClaim: "org_id",
      permissionSetClaim: null,
      defaultPermissionSetId: everything.id,
      constraintsClaim: null,
      maxTokenLifetimeSeconds: 3_600,
    },
    acme.ownerId,
  );
  credentials["customer JWT"] = await new SignJWT({ org_id: NORTHWIND })
    .setProtectedHeader({ alg: "RS256", kid: "idp-1" })
    .setIssuer(ISSUER)
    .setAudience(AUDIENCE)
    .setSubject("auth0|user-17")
    .setIssuedAt()
    .setExpirationTime("10m")
    .sign(idp.privateKey);

  const signing = await createSigningKey({
    projectId: project.id,
    label: "agents",
    roles: [],
    scopes: ["mcp:invoke"],
    actorUserId: acme.ownerId,
  });
  if (signing === "limit") throw new Error("signing key limit");
  const now = Math.floor(Date.now() / 1_000);
  credentials["signing-key JWT"] = await new SignJWT({
    tenant: NORTHWIND,
    permission_set: "everything",
  })
    .setProtectedHeader({ alg: "EdDSA", kid: signing.key.kid })
    .setAudience(signingKeyAudience(project.protocolName))
    .setSubject("agent-user-17")
    .setIssuedAt(now)
    .setExpirationTime(now + 600)
    .sign(createPrivateKey({ key: signing.privateJwk, format: "jwk" }));

  // A northwind user signed in to MCP through acme's login.
  const [oidc] = await db
    .insert(embedOidcClients)
    .values({
      projectId: project.id,
      jwtIssuerId: (
        await db
          .select({ id: embedJwtIssuers.id })
          .from(embedJwtIssuers)
          .where(eq(embedJwtIssuers.projectId, project.id))
      )[0]!.id,
      issuer: ISSUER,
      authorizationEndpoint: `${ISSUER}authorize`,
      tokenEndpoint: `${ISSUER}oauth/token`,
      jwksUri: `${ISSUER}.well-known/jwks.json`,
      idTokenAlgorithms: ["RS256"],
      tokenEndpointAuthMethod: "client_secret_basic",
      clientId: randomUUID(),
      clientSecret: {
        keyProvider: "test",
        keyReference: null,
        encryptedDataKey: null,
        keyVersion: null,
        iv: "iv",
        ciphertext: "x",
      } as never,
      scopes: ["openid"],
    })
    .returning({ id: embedOidcClients.id });
  const [grant] = await db
    .insert(tenantMcpGrants)
    .values({
      projectId: project.id,
      oidcClientId: oidc!.id,
      issuer: ISSUER,
      subject: "auth0|user-17",
      subjectLabel: "user17@northwind.example",
      tenantKey: NORTHWIND,
      permissionSetId: everything.id,
      constraints: [],
      clientId: "hqmci_matrix",
      clientName: "Claude",
      authenticatedAt: new Date(),
    })
    .returning({ id: tenantMcpGrants.id });
  const mcpTokens = await issueTenantMcpTokens(grant!.id);
  credentials["customer MCP token"] = mcpTokens!.accessToken;

  // MCP OAuth grants: one approved for northwind, one for internal data only.
  for (const [name, tenants] of [
    ["MCP OAuth token (northwind)", [NORTHWIND]],
    ["MCP OAuth token (internal only)", []],
  ] as const) {
    const grant = await createGatewayCredential({
      projectId: project.id,
      createdByUserId: acme.ownerId,
      label: name,
      roles: [],
      scopes: ["mcp:invoke"],
      kind: "oauth",
      tenantAuthority: tenants.length
        ? { kind: "bound", tenants: [...tenants] }
        : { kind: "trusted-server" },
    });
    const token = `hqmcp_matrix_${randomUUID()}`;
    credentials[name] = token;
    mocks.oauthGrants.set(token, {
      credentialId: grant.id,
      projectId: project.id,
      kind: "oauth",
      userId: acme.ownerId,
      roles: [],
      scopes: ["mcp:invoke"],
      tenantAuthority: tenants.length ? { kind: "bound", tenants } : { kind: "internal" },
    });
  }

  // The app's own credentials.
  credentials["management token"] = (
    await createManagementToken({
      userId: acme.ownerId,
      organizationId: acme.organizationId,
      label: "matrix",
      createdVia: "cli",
    })
  ).token;
  credentials["deploy key"] = (
    await createDeploymentCredential({
      projectId: project.id,
      createdByUserId: acme.ownerId,
      label: "ci",
    })
  ).token;
  credentials["garbage"] = "not-a-real-token";
});

afterAll(async () => {
  await purgeIsolationRows();
});

beforeEach(() => {
  mocks.dispatchDatasetRequest.mockReset();
  mocks.dispatchDatasetRequest.mockImplementation(async () => Response.json({ data: [] }));
  mocks.dispatchEventRequest.mockReset();
  mocks.dispatchEventRequest.mockImplementation(async () => Response.json({ data: [] }));
  mocks.getSession.mockResolvedValue(null);
});

// ---------------------------------------------------------------------------
// The services.

/** A request's credential (by name, looked up when the test runs, after seeding) and headers. */
type Call = {
  readonly credential?: string;
  readonly bearer?: string;
  readonly headers?: Record<string, string>;
};
const auth = ({ credential, bearer, headers = {} }: Call) => {
  const token = bearer ?? (credential === undefined ? undefined : credentials[credential]);
  if (credential !== undefined && token === undefined)
    throw new Error(`No credential named "${credential}" was seeded.`);
  return { ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers };
};
const customerHost = () => `${project.endpointSlug}.hypequery.app`;
const datasetPath = (dataset: DatasetName) => ["api", "analytics", "datasets", dataset, "query"];
const QUERY = JSON.stringify({ measures: ["revenue"] });
/** `initialize`: it authenticates like every MCP call, without needing a session first. */
const MCP_LIST = JSON.stringify({
  jsonrpc: "2.0",
  id: 1,
  method: "initialize",
  params: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "matrix", version: "0" },
  },
});
const MCP_HEADERS = {
  "content-type": "application/json",
  accept: "application/json, text/event-stream",
};

const services = {
  "REST, app origin": (call: Call, dataset: DatasetName = "orders") =>
    appRest(
      new Request(
        `https://app.hypequery.test/api/gateway/${project.protocolName}/execute/${datasetPath(dataset).join("/")}`,
        {
          method: "POST",
          headers: { "content-type": "application/json", ...auth(call) },
          body: QUERY,
        },
      ),
      { params: Promise.resolve({ project: project.protocolName, path: datasetPath(dataset) }) },
    ),
  "REST, customer origin": (call: Call, dataset: DatasetName = "orders") =>
    customerPOST(
      new Request(
        `https://app.hypequery.test/api/customer-gateway/${datasetPath(dataset).join("/")}`,
        {
          method: "POST",
          headers: { host: customerHost(), "content-type": "application/json", ...auth(call) },
          body: QUERY,
        },
      ),
      { params: Promise.resolve({ path: datasetPath(dataset) }) },
    ),
  "events, app origin": (call: Call) =>
    appEvents(
      new Request(
        `https://app.hypequery.test/api/gateway/${project.protocolName}/events/${datasetPath("orders").join("/")}`,
        {
          method: "POST",
          headers: { "content-type": "application/json", ...auth(call) },
          body: JSON.stringify({ kind: "funnel", steps: [] }),
        },
      ),
      { params: Promise.resolve({ project: project.protocolName, path: datasetPath("orders") }) },
    ),
  "MCP, app origin": (call: Call) =>
    appMcp(
      new Request(`https://app.hypequery.test/api/gateway/${project.protocolName}/mcp`, {
        method: "POST",
        headers: { ...MCP_HEADERS, ...auth(call) },
        body: MCP_LIST,
      }),
      { params: Promise.resolve({ project: project.protocolName }) },
    ),
  "MCP, customer origin": (call: Call) =>
    customerPOST(
      new Request("https://app.hypequery.test/api/customer-gateway/mcp", {
        method: "POST",
        headers: { host: customerHost(), ...MCP_HEADERS, ...auth(call) },
        body: MCP_LIST,
      }),
      { params: Promise.resolve({ path: ["mcp"] }) },
    ),
  "mint end-user token": (call: Call) =>
    customerPOST(
      new Request("https://app.hypequery.test/api/customer-gateway/embed/tokens", {
        method: "POST",
        headers: { host: customerHost(), "content-type": "application/json", ...auth(call) },
        body: JSON.stringify({
          subject: "user-99",
          tenantId: NORTHWIND,
          permissionSet: "everything",
        }),
      }),
      { params: Promise.resolve({ path: ["embed", "tokens"] }) },
    ),
  "sync customers": (call: Call) =>
    customerPOST(
      new Request("https://app.hypequery.test/api/customer-gateway/embed/tenants", {
        method: "POST",
        headers: { host: customerHost(), "content-type": "application/json", ...auth(call) },
        body: JSON.stringify({ tenants: [{ tenantKey: NORTHWIND, displayName: "Northwind" }] }),
      }),
      { params: Promise.resolve({ path: ["embed", "tenants"] }) },
    ),
  "embed catalog": (call: Call) =>
    customerGET(
      new Request("https://app.hypequery.test/api/customer-gateway/embed/catalog", {
        headers: { host: customerHost(), ...auth(call) },
      }),
      { params: Promise.resolve({ path: ["embed", "catalog"] }) },
    ),
  "embed usage": (call: Call) =>
    customerGET(
      new Request("https://app.hypequery.test/api/customer-gateway/embed/usage", {
        headers: { host: customerHost(), ...auth(call) },
      }),
      { params: Promise.resolve({ path: ["embed", "usage"] }) },
    ),
  "embed chats": (call: Call) =>
    customerGET(
      new Request("https://app.hypequery.test/api/customer-gateway/embed/threads", {
        headers: { host: customerHost(), ...auth(call) },
      }),
      { params: Promise.resolve({ path: ["embed", "threads"] }) },
    ),
  "embed dashboards": (call: Call) =>
    customerGET(
      new Request("https://app.hypequery.test/api/customer-gateway/embed/dashboards", {
        headers: { host: customerHost(), ...auth(call) },
      }),
      { params: Promise.resolve({ path: ["embed", "dashboards"] }) },
    ),
  "embed answer query": (call: Call) =>
    customerPOST(
      new Request("https://app.hypequery.test/api/customer-gateway/embed/query", {
        method: "POST",
        headers: { host: customerHost(), "content-type": "application/json", ...auth(call) },
        body: JSON.stringify({ dataset: "orders", query: { measures: ["revenue"] } }),
      }),
      { params: Promise.resolve({ path: ["embed", "query"] }) },
    ),
  "embed catalog, app origin": (call: Call) =>
    appEmbedCatalog(
      new Request(`https://app.hypequery.test/api/gateway/${project.protocolName}/embed/catalog`, {
        headers: auth(call),
      }),
      { params: Promise.resolve({ project: project.protocolName }) },
    ),
  "management API": (call: Call) =>
    v1ProjectsGET(new Request("https://app.hypequery.test/v1/projects", { headers: auth(call) }), {
      params: Promise.resolve({ path: [] }),
    }),
  "App member MCP": (call: Call) =>
    memberMcp(
      new Request("https://app.hypequery.test/mcp", {
        method: "POST",
        headers: { ...MCP_HEADERS, ...auth(call) },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: {
            protocolVersion: "2025-06-18",
            capabilities: {},
            clientInfo: { name: "matrix", version: "0" },
          },
        }),
      }),
    ),
} as const;
type Service = keyof typeof services;

/** The customer the last stubbed query ran as. */
function ranAs() {
  const call = mocks.dispatchDatasetRequest.mock.calls.at(-1)?.[0] as
    { tenantId: string | undefined; customers?: "all" } | undefined;
  if (!call) return "nothing ran";
  return call.customers === "all" ? "every customer" : (call.tenantId ?? "no customer");
}

async function observe(service: Service, call: Call) {
  const response = await (services[service] as (call: Call) => Promise<Response>)(call);
  return { status: response.status, ranAs: ranAs(), body: await response.text() };
}

/** What a credential gets on a service: a status, and for data services who it ran as. */
type Outcome = { status: number; ranAs?: string } | "allowed" | "refused";

function check(service: Service, name: string, call: Call, expected: Outcome) {
  it(`${name} → ${service}`, async () => {
    const seen = await observe(service, call);
    const label = `${name} on ${service}: ${seen.status} ${seen.body.slice(0, 200)}`;
    if (expected === "allowed") {
      expect([401, 403], label).not.toContain(seen.status);
      expect(seen.status, label).toBeLessThan(500);
    } else if (expected === "refused") {
      expect([401, 403, 404], label).toContain(seen.status);
      expect(seen.ranAs, label).toBe("nothing ran");
    } else {
      expect(seen.status, label).toBe(expected.status);
      if (expected.ranAs !== undefined) expect(seen.ranAs, label).toBe(expected.ranAs);
      if (expected.status >= 400) expect(seen.ranAs, label).toBe("nothing ran");
    }
  });
}

const as = (name: string, headers: Record<string, string> = {}): Call => ({
  credential: name,
  headers,
});
const forCustomer = (tenant: string) => ({ "x-hypequery-tenant-id": tenant });

// ---------------------------------------------------------------------------
// The matrix. Credentials are named here and resolved when each test runs.

const KEYS_REFUSED = ["key: expired", "key: revoked", "key: another org's", "garbage"] as const;
const END_USER = ["minted token", "customer JWT", "signing-key JWT"] as const;
const NOT_FOR_DATA = ["management token", "deploy key", "customer MCP token"] as const;

describe("access matrix: data over REST (real Postgres)", () => {
  for (const service of ["REST, app origin", "REST, customer origin"] as const) {
    describe(service, () => {
      // A key for any customer runs as the customer it names, and needs one for per-customer data.
      it(`key: any customer → ${service}: runs as the named customer, needs one for per-customer data`, async () => {
        expect(await observe(service, as("key: any customer", forCustomer(CONTOSO)))).toMatchObject(
          {
            status: 200,
            ranAs: CONTOSO,
          },
        );
        // Naming none, the request goes on with no customer: the executor then refuses a
        // per-customer dataset rather than read every customer's rows (apps/executor
        // organisations.isolation.test.ts, "refuses a tenant-required dataset without a tenant").
        mocks.dispatchDatasetRequest.mockClear();
        expect(await observe(service, as("key: any customer"))).toMatchObject({
          ranAs: "no customer",
        });
      });
      it(`key: bound to northwind → ${service}: runs as northwind unasked, refuses contoso`, async () => {
        expect(await observe(service, as("key: bound to northwind"))).toMatchObject({
          status: 200,
          ranAs: NORTHWIND,
        });
        mocks.dispatchDatasetRequest.mockClear();
        expect(
          await observe(service, as("key: bound to northwind", forCustomer(CONTOSO))),
        ).toMatchObject({ status: 403, ranAs: "nothing ran" });
      });
      it(`key: bound to two → ${service}: must name one of them`, async () => {
        expect(await observe(service, as("key: bound to two", forCustomer(CONTOSO)))).toMatchObject(
          {
            status: 200,
            ranAs: CONTOSO,
          },
        );
        mocks.dispatchDatasetRequest.mockClear();
        const unnamed = await observe(service, as("key: bound to two"));
        expect(unnamed.ranAs).toBe("nothing ran");
        expect(unnamed.status).toBeGreaterThanOrEqual(400);
        expect(
          await observe(service, as("key: bound to two", forCustomer("initech"))),
        ).toMatchObject({ status: 403, ranAs: "nothing ran" });
      });
      check(
        service,
        "key: no mcp scope (REST needs none)",
        as("key: no mcp scope", forCustomer(NORTHWIND)),
        {
          status: 200,
          ranAs: NORTHWIND,
        },
      );
      for (const name of KEYS_REFUSED)
        check(service, name, as(name, forCustomer(NORTHWIND)), "refused");
      for (const name of END_USER) {
        check(service, name, as(name), { status: 200, ranAs: NORTHWIND });
        check(service, `${name} naming another customer`, as(name, forCustomer(CONTOSO)), {
          status: 403,
        });
      }
      for (const name of NOT_FOR_DATA) check(service, name, as(name), "refused");
      check(service, "no credential", {}, "refused");
    });
  }

  it("a member's session runs on the app origin (naming no customer unless asked), never on the customer origin", async () => {
    // Signed in only with the session cookie, as Better Auth reads it.
    mocks.getSession.mockImplementation(async ({ headers }: { headers: Headers }) =>
      headers.get("cookie")?.includes("better-auth.session_token")
        ? { user: { id: acme.ownerId } }
        : null,
    );
    const cookie = "better-auth.session_token=signed-in";
    const app = await observe("REST, app origin", {
      headers: { "sec-fetch-site": "same-origin", cookie },
    });
    expect(app).toMatchObject({ status: 200, ranAs: "no customer" });
    mocks.dispatchDatasetRequest.mockClear();
    const customer = await observe("REST, customer origin", {
      headers: { "sec-fetch-site": "same-origin", cookie },
    });
    expect(customer.ranAs).toBe("nothing ran");
    expect([401, 403]).toContain(customer.status);
  });

  // Decision 0014: the app's gateway always wants a credential or a session; a `public`
  // dataset only drops the role and scope checks.
  it("a public dataset still needs a credential, but no customer, role or scope", async () => {
    for (const service of ["REST, app origin", "REST, customer origin"] as const) {
      const run = services[service] as (c: Call, d: DatasetName) => Promise<Response>;
      const anonymous = await run({}, "rates");
      expect([401, 403], `${service} anonymous`).toContain(anonymous.status);
      expect(ranAs()).toBe("nothing ran");
      const keyed = await run(as("key: no mcp scope"), "rates");
      expect(keyed.status, `${service} keyed: ${await keyed.clone().text()}`).toBe(200);
      expect(ranAs()).toBe("no customer");
      mocks.dispatchDatasetRequest.mockClear();
    }
  });
});

// Dataset roles and scopes are enforced by the executor (Core's `satisfiesDeploymentAccess`;
// apps/executor organisations.isolation.test.ts, "rechecks the endpoint's roles at the
// executor"). The gateway's half is to hand it exactly the caller's roles and scopes.
describe("access matrix: dataset roles and scopes reach the executor (real Postgres)", () => {
  beforeAll(async () => {
    await key("key: finance role", { roles: ["finance"], scopes: [] });
    await key("key: orders:read scope", { roles: [], scopes: ["orders:read"] });
    await key("key: role and scope", { roles: ["finance"], scopes: ["orders:read"] });
  });
  /** The roles and scopes the last stubbed query was sent with. */
  const sentPrincipal = () =>
    (
      mocks.dispatchDatasetRequest.mock.calls.at(-1)?.[0] as
        { principal: { roles: readonly string[]; scopes: readonly string[] } | null } | undefined
    )?.principal;
  const run = (
    credential: string,
    dataset: DatasetName,
    headers: Record<string, string> = forCustomer(NORTHWIND),
  ) =>
    (services["REST, app origin"] as (c: Call, d: DatasetName) => Promise<Response>)(
      { credential, headers },
      dataset,
    );

  for (const [credential, roles, scopes] of [
    ["key: finance role", ["finance"], []],
    ["key: orders:read scope", [], ["orders:read"]],
    ["key: role and scope", ["finance"], ["orders:read"]],
  ] as const) {
    it(`${credential} → its roles and scopes, on every dataset`, async () => {
      for (const dataset of ["finance", "scoped", "orders"] as const) {
        expect((await run(credential, dataset)).status, dataset).toBe(200);
        expect(sentPrincipal(), dataset).toMatchObject({ roles, scopes });
      }
    });
  }

  it("an end user carries the roles and scopes of the key that minted their token, no more", async () => {
    // The minted token came from "key: any customer": no roles, the MCP scope.
    expect((await run("minted token", "finance", {})).status).toBe(200);
    expect(sentPrincipal()).toMatchObject({ roles: [], scopes: ["mcp:invoke"] });
  });

  it("a member's session carries their app role and no scopes", async () => {
    mocks.getSession.mockResolvedValue({ user: { id: acme.ownerId } });
    const response = await (
      services["REST, app origin"] as (c: Call, d: DatasetName) => Promise<Response>
    )({ headers: { "sec-fetch-site": "same-origin" } }, "finance");
    expect(response.status).toBe(200);
    expect(sentPrincipal()).toMatchObject({ roles: ["owner"], scopes: [] });
  });
});

describe("access matrix: funnel and retention events (real Postgres)", () => {
  const service = "events, app origin" as const;
  check(service, "key: any customer", as("key: any customer", forCustomer(NORTHWIND)), "allowed");
  for (const name of END_USER) check(service, name, as(name), "allowed");
  for (const name of [...KEYS_REFUSED, ...NOT_FOR_DATA] as const)
    check(service, name, as(name), "refused");
  check(service, "no credential", {}, "refused");
});

describe("access matrix: MCP (real Postgres)", () => {
  for (const service of ["MCP, app origin", "MCP, customer origin"] as const) {
    describe(service, () => {
      check(service, "key: any customer", as("key: any customer", forCustomer(NORTHWIND)), {
        status: 200,
      });
      check(service, "key: bound to northwind", as("key: bound to northwind"), { status: 200 });
      check(service, "key: no mcp scope", as("key: no mcp scope", forCustomer(NORTHWIND)), {
        status: 403,
      });
      for (const name of END_USER) check(service, name, as(name), { status: 200 });
      for (const name of [...KEYS_REFUSED, "management token", "deploy key"] as const)
        check(service, name, as(name), "refused");
      check(service, "no credential", {}, "refused");
    });
  }
  check("MCP, customer origin", "customer MCP token", as("customer MCP token"), { status: 200 });
  check(
    "MCP, app origin",
    "customer MCP token (customer origin only)",
    as("customer MCP token"),
    "refused",
  );
});

describe("access matrix: MCP OAuth tokens (real Postgres)", () => {
  const OAUTH = ["MCP OAuth token (northwind)", "MCP OAuth token (internal only)"] as const;
  for (const service of ["MCP, app origin", "MCP, customer origin"] as const) {
    check(service, "MCP OAuth token (northwind)", as("MCP OAuth token (northwind)"), {
      status: 200,
    });
    check(service, "MCP OAuth token (internal only)", as("MCP OAuth token (internal only)"), {
      status: 200,
    });
    // Approved for internal data only: it may not act for any customer.
    check(
      service,
      "MCP OAuth token (internal only) naming a customer",
      as("MCP OAuth token (internal only)", forCustomer(NORTHWIND)),
      "refused",
    );
    check(
      service,
      "MCP OAuth token (northwind) naming contoso",
      as("MCP OAuth token (northwind)", forCustomer(CONTOSO)),
      "refused",
    );
  }
  // MCP only: never REST, the embed, minting, or the app's own APIs.
  for (const service of [
    "REST, app origin",
    "REST, customer origin",
    "events, app origin",
    "mint end-user token",
    "embed catalog",
    "embed answer query",
    "management API",
    "App member MCP",
  ] as const)
    for (const name of OAUTH) check(service, name, as(name), "refused");
});

describe("access matrix: minting tokens and syncing customers (real Postgres)", () => {
  for (const service of ["mint end-user token", "sync customers"] as const) {
    describe(service, () => {
      check(service, "key: any customer", as("key: any customer"), "allowed");
      for (const name of [...END_USER, ...KEYS_REFUSED, ...NOT_FOR_DATA] as const)
        check(service, name, as(name), "refused");
      check(service, "no credential", {}, "refused");
    });
  }
  check(
    "mint end-user token",
    "key: bound to northwind, for northwind",
    as("key: bound to northwind"),
    "allowed",
  );
});

describe("access matrix: the embed's own routes (real Postgres)", () => {
  for (const service of [
    "embed catalog",
    "embed usage",
    "embed chats",
    "embed dashboards",
    "embed answer query",
    "embed catalog, app origin",
  ] as const) {
    describe(service, () => {
      for (const name of END_USER) check(service, name, as(name), "allowed");
      for (const name of ["key: any customer", ...KEYS_REFUSED, ...NOT_FOR_DATA] as const)
        check(service, name, as(name), "refused");
      check(service, "no credential", {}, "refused");
    });
  }
  it("an embed answer query runs as the end user's customer", async () => {
    const seen = await observe("embed answer query", as("minted token"));
    expect(seen).toMatchObject({ status: 200, ranAs: NORTHWIND });
  });
  it("a listed origin may call the embed on the customer origin; an unlisted one may not", async () => {
    const listed = await observe("embed catalog", as("minted token", { origin: APP_ORIGIN }));
    expect(listed.status).toBe(200);
    const unlisted = await observe(
      "embed catalog",
      as("minted token", { origin: "https://evil.example" }),
    );
    expect(unlisted.status).toBe(403);
  });
});

describe("access matrix: the app's own APIs (real Postgres)", () => {
  check("management API", "management token", as("management token"), { status: 200 });
  for (const name of [
    "key: any customer",
    ...END_USER,
    "deploy key",
    "customer MCP token",
    "garbage",
  ] as const)
    check("management API", name, as(name), "refused");
  check("management API", "no credential", {}, "refused");

  for (const name of [
    "key: any customer",
    ...END_USER,
    "deploy key",
    "customer MCP token",
    "garbage",
  ] as const)
    check("App member MCP", name, as(name), "refused");
  check("App member MCP", "no credential", {}, "refused");
});

// A chat answer filters on the dataset's time field ("last 12 months"). Core accepts that
// filter whenever the time field is visible, so a dashboard keeping the answer must too.
describe("access matrix: saving an answer with a date range to a dashboard (real Postgres)", () => {
  let timeHiddenToken: string;
  beforeAll(async () => {
    const noTime = await createEmbedPermissionSet(project.id, {
      name: "no-dates",
      label: "No dates",
      datasets: { orders: { dimensions: ["status", "org_id"], measures: "*" } },
      starterPrompts: [],
      allowExport: false,
      showQuery: true,
      modelTier: "standard",
      limits,
    });
    const any = (
      await db
        .select({ id: gatewayCredentials.id })
        .from(gatewayCredentials)
        .where(eq(gatewayCredentials.label, "key: any customer"))
    )[0]!;
    timeHiddenToken = (
      await signEmbedToken(
        {
          credentialId: any.id,
          target: project.target,
          subject: "user-18",
          tenantId: NORTHWIND,
          permissionSetId: noTime.id,
          constraints: [],
        },
        serverEnvironment().embedSigningKeys!,
        { ttlSeconds: 600 },
      )
    ).token;
  });
  const lastYear = {
    version: 1,
    title: "Orders, last 12 months",
    tiles: [
      {
        id: "t1",
        title: "Revenue by month",
        dataset: "orders",
        query: {
          measures: ["revenue"],
          by: "month",
          filters: [
            {
              kind: "comparison",
              operator: "inDateRange",
              left: { kind: "reference", name: "shipped_at" },
              right: { kind: "literal", value: "last 12 months" },
            },
          ],
        },
        chart: { type: "line", x: "period", y: ["revenue"] },
      },
    ],
    filters: [],
  };
  const save = (bearer: string) =>
    customerPOST(
      new Request("https://app.hypequery.test/api/customer-gateway/embed/dashboards", {
        method: "POST",
        headers: {
          host: customerHost(),
          "content-type": "application/json",
          authorization: `Bearer ${bearer}`,
        },
        body: JSON.stringify({ document: lastYear }),
      }),
      { params: Promise.resolve({ path: ["embed", "dashboards"] }) },
    );

  it("an end user who can see the time field saves it", async () => {
    const response = await save(credentials["minted token"]!);
    expect(response.status, await response.clone().text()).toBe(201);
  });
  it("an end user whose permission set hides the time field can't", async () => {
    const response = await save(timeHiddenToken);
    // The analyses handler's refusal for a tile outside the permission set.
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({
      error: { code: "HQ_CLOUD_DASHBOARD_DATASET_UNAVAILABLE" },
    });
  });
});

// Settings that read like restrictions and are not. None lets one customer
// read another's data; docs/threat-model.md lists them under "Residual risks".
describe("access matrix: open product decisions (not asserted)", () => {
  it.todo("sign-in mode 'internal only' refuses customer tokens (gap 1: not enforced today)");
  it.todo("sign-in mode 'only your server' refuses browser origins (gap 1: not enforced today)");
  it.todo("permission set export off is enforced by the server (gap 2: UI only today)");
  it.todo(
    "an unlisted origin is refused on the app-origin embed routes (gap 3: not checked today)",
  );
  it.todo("funnel and retention events on the customer origin (gap 4: app origin only today)");
});

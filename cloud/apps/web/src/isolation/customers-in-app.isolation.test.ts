import { createHash, randomBytes } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT, type JWTPayload } from "jose";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Customer isolation, against a real Postgres: two
 * customers of Company X ("Acme") connect the hypequery app at the app
 * origin's /mcp, find Acme by work email, sign in with Acme's own (mocked)
 * OpenID provider, and query. Each sees only their own tenant's rows and
 * their permission set's fields, lists no management tools, and can't reach
 * another tenant or project through arguments. Unlisted companies are never
 * found; unlisting ends discovery and new sign-ins, not existing grants.
 * Only the provider's endpoints, its key set and the executor are stand-ins.
 */

const providerKeys = await generateKeyPair("RS256");
const jwks = {
  keys: [{ ...(await exportJWK(providerKeys.publicKey)), kid: "idp-1", alg: "RS256" }],
};

const mocks = vi.hoisted(() => ({ tokenEndpoint: vi.fn(), execute: vi.fn() }));

vi.mock("@/lib/embed-jwt/jwks", () => ({
  embedJwksCache: () => createLocalJWKSet(jwks),
  checkJwks: async () => ({ keyCount: 1 }),
}));
vi.mock("@/lib/http/public-https-get", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/http/public-https-get")>()),
  publicHttpsRequest: mocks.tokenEndpoint,
}));
vi.mock("@/lib/execution/inflight-executions", () => ({
  invokeExecutionServiceShared: mocks.execute,
}));
vi.mock("@/lib/secrets/runtime-cipher", async () => {
  const { localSecretCipherFromEnvironment } = await import("@/lib/secrets/cipher");
  const cipher = localSecretCipherFromEnvironment({
    CLICKHOUSE_CREDENTIAL_KEYS: JSON.stringify({ "1": Buffer.alloc(32, 7).toString("base64") }),
    CLICKHOUSE_CREDENTIAL_CURRENT_KEY_VERSION: "1",
  });
  return { secretCipherForRuntime: () => cipher };
});

import { GET as authGet, POST as authPost } from "@/app/api/auth/[...all]/route";
import {
  GET as gatewayGet,
  POST as gatewayPost,
} from "@/app/api/customer-gateway/[[...path]]/route";
import { POST as discoverRoute } from "@/app/api/oauth/customer/discover/route";
import { POST as startRoute } from "@/app/api/oauth/customer/start/route";
import { db } from "@/db";
import {
  auditEvents,
  customerAppListings,
  embedTenants,
  mcpOAuthClient,
  tenantMcpGrants,
} from "@/db/schema";
import { handleConnectorRequest } from "@/lib/connector/route";
import { saveCustomerAppListing } from "@/lib/customer-app/listing-store";
import { authenticateAppClient } from "@/lib/customer-app/token";
import { createEmbedPermissionSet, createEmbedTenant } from "@/lib/embed-access/store";
import { saveEmbedJwtIssuer } from "@/lib/embed-jwt/store";
import { writeAllCustomersNote, writeTenantNote } from "@/lib/customer-context/store";
import { customerEndpointOrigin } from "@/lib/endpoints/customer-host";
import { revokeTenantMcpGrant } from "@/lib/tenant-mcp/grant-store";
import { saveEmbedOidcClient } from "@/lib/tenant-mcp/oidc-client-store";
import { userActor } from "@/lib/audit/events";
import {
  purgeIsolationRows,
  seedOrganisation,
  type SeededOrganisation,
  type SeededProject,
} from "./fixtures";

const ORIGIN = "http://localhost:3000";
const RESOURCE = `${ORIGIN}/mcp`;
const REDIRECT = "http://127.0.0.1:49317/callback";
const ISSUER = "https://acme.eu.auth0.com/";
const UPSTREAM_CLIENT = "cloud-at-acme";
const provider = {
  issuer: ISSUER,
  authorizationEndpoint: "https://acme.eu.auth0.com/authorize",
  tokenEndpoint: "https://acme.eu.auth0.com/oauth/token",
  jwksUri: "https://acme.eu.auth0.com/.well-known/jwks.json",
  idTokenAlgorithms: ["RS256"],
  tokenEndpointAuthMethod: "client_secret_basic" as const,
  offlineAccess: true,
};

let acme: SeededOrganisation;
let globex: SeededOrganisation;
let listingRevision = 0;
const clientIds: string[] = [];
const issuedCodes = new Map<string, { nonce: string; challenge: string; claims: JWTPayload }>();

async function idToken(claims: JWTPayload) {
  return new SignJWT({ email: "user@northwind.test", ...claims })
    .setProtectedHeader({ alg: "RS256", kid: "idp-1" })
    .setIssuer(ISSUER)
    .setAudience(UPSTREAM_CLIENT)
    .setSubject(typeof claims.sub === "string" ? claims.sub : "auth0|ann")
    .setIssuedAt()
    .setExpirationTime("10m")
    .sign(providerKeys.privateKey);
}

/** Acme's sign-in, JWT issuer, two tenants and a revenue-only permission set, on one project. */
async function setUpCompany(project: SeededProject, ownerId: string) {
  const set = await createEmbedPermissionSet(project.id, {
    name: "revenue-only",
    label: "Revenue only",
    datasets: { orders: { dimensions: [], measures: ["revenue"] } },
    starterPrompts: [],
    allowExport: false,
    showQuery: true,
    modelTier: "standard",
    limits: { messagesPerUserPerDay: 50, messagesPerTenantPerDay: 1_000 },
  });
  await saveEmbedJwtIssuer(
    project.id,
    {
      credentialId: null,
      roles: ["analyst"],
      scopes: [],
      issuer: ISSUER,
      audience: "https://api.acme.example",
      jwksUri: provider.jwksUri,
      algorithms: ["RS256"],
      subjectClaim: "sub",
      tenantClaim: "org_id",
      permissionSetClaim: "hq_set",
      defaultPermissionSetId: set.id,
      constraintsClaim: "hq_constraints",
      maxTokenLifetimeSeconds: 3_600,
    },
    ownerId,
  );
  await saveEmbedOidcClient(
    project.id,
    { issuer: ISSUER, clientId: UPSTREAM_CLIENT, clientSecret: "upstream-secret" },
    provider,
    ownerId,
  );
  for (const [tenantKey, displayName] of [
    ["northwind", "Northwind"],
    ["contoso", "Contoso"],
  ]) {
    await createEmbedTenant(project.id, {
      tenantKey: tenantKey!,
      displayName: displayName!,
      enabled: true,
    });
  }
}

async function list(project: SeededProject, ownerId: string, enabled: boolean, name: string) {
  const saved = await saveCustomerAppListing(
    project.id,
    {
      enabled,
      displayName: name,
      discoveryDomains: ["northwind.test", "contoso.test"],
      expectedRevision: project === acme.production ? listingRevision : 0,
    },
    ownerId,
  );
  if (saved.status !== "saved") throw new Error(saved.status);
  if (project === acme.production) listingRevision = saved.listing.revision;
}

beforeAll(async () => {
  vi.stubEnv(
    "CLICKHOUSE_CREDENTIAL_KEYS",
    JSON.stringify({ 1: Buffer.alloc(32, 7).toString("base64") }),
  );
  vi.stubEnv("CLICKHOUSE_CREDENTIAL_CURRENT_KEY_VERSION", "1");
  await purgeIsolationRows();
  acme = await seedOrganisation("customers-app");
  globex = await seedOrganisation("customers-app-unlisted");
  await setUpCompany(acme.production, acme.ownerId);
  await setUpCompany(globex.production, globex.ownerId);
  await list(acme.production, acme.ownerId, true, "Acme Analytics");
  // Globex has sign-in configured too, but never opted in.
  await list(globex.production, globex.ownerId, false, "Globex Insights");
  await authGet(new Request(`${ORIGIN}/api/auth/.well-known/oauth-authorization-server`));
});

afterAll(async () => {
  vi.unstubAllEnvs();
  for (const clientId of clientIds) {
    await db.delete(mcpOAuthClient).where(eq(mcpOAuthClient.clientId, clientId));
  }
  await purgeIsolationRows();
});

beforeEach(() => {
  mocks.execute.mockReset();
  mocks.execute.mockImplementation(async () => ({
    shared: false,
    result: {
      ok: true,
      result: {
        kind: "hypequery-semantic-invocation-result",
        version: 1,
        activationRevision: acme.production.revision,
        data: [{ revenue: 42 }],
        meta: { rowCount: 1 },
      },
    },
  }));
  mocks.tokenEndpoint.mockReset();
  mocks.tokenEndpoint.mockImplementation(async (_url: string, options: { body: string }) => {
    const form = new URLSearchParams(options.body);
    if (form.get("grant_type") === "refresh_token") {
      return { status: 200, body: JSON.stringify({ refresh_token: "idp-rt-next" }) };
    }
    const issued = issuedCodes.get(form.get("code") ?? "");
    const verifier = form.get("code_verifier") ?? "";
    if (!issued || createHash("sha256").update(verifier).digest("base64url") !== issued.challenge) {
      return { status: 400, body: JSON.stringify({ error: "invalid_grant" }) };
    }
    return {
      status: 200,
      body: JSON.stringify({
        id_token: await idToken({ nonce: issued.nonce, ...issued.claims }),
        refresh_token: "idp-rt-0",
      }),
    };
  });
});

// -- helpers ------------------------------------------------------------------

let address = 0;
/** Each call comes from its own address, so the suite never trips the rate limit by accident. */
function browserPost(url: string, body: unknown) {
  address += 1;
  return new Request(url, {
    method: "POST",
    headers: {
      origin: ORIGIN,
      "content-type": "application/json",
      "x-forwarded-for": `198.51.100.${address % 250}`,
    },
    body: JSON.stringify(body),
  });
}

async function discover(query: { email: string } | { name: string }) {
  const response = await discoverRoute(browserPost(`${ORIGIN}/api/oauth/customer/discover`, query));
  expect(response.status).toBe(200);
  return (await response.json()) as {
    companies: { id: string; displayName: string; host: string }[];
    hint: string | null;
  };
}

function customerRequest(
  project: SeededProject,
  path: string,
  init: { method?: string; headers?: Record<string, string>; body?: string } = {},
) {
  const origin = customerEndpointOrigin(project.endpointSlug);
  const parts = path.split("?")[0]!.split("/").filter(Boolean);
  const request = new Request(`${origin}${path}`, {
    method: init.method ?? "GET",
    headers: { host: new URL(origin).host, ...init.headers },
    ...(init.body === undefined ? {} : { body: init.body }),
  });
  const context = { params: Promise.resolve({ path: parts }) };
  return (init.method ?? "GET") === "GET"
    ? gatewayGet(request, context)
    : gatewayPost(request, context);
}

async function registerClient() {
  const registration = await authPost(
    new Request(`${ORIGIN}/api/auth/oauth2/register`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        client_name: "Claude",
        redirect_uris: [REDIRECT],
        token_endpoint_auth_method: "none",
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
        resources: [RESOURCE],
      }),
    }),
  );
  expect(registration.status, await registration.clone().text()).toBe(201);
  const { client_id: clientId } = (await registration.json()) as { client_id: string };
  clientIds.push(clientId);
  return clientId;
}

type Tokens = { access_token: string; refresh_token: string; scope: string };

/** The whole path: the app's authorize, the choice, discovery, Acme's login, the app's token endpoint. */
async function connectAsCustomer(claims: JWTPayload, email = "ann@northwind.test") {
  const clientId = await registerClient();
  const verifier = randomBytes(32).toString("base64url");
  const authorize = new URL(`${ORIGIN}/api/auth/oauth2/authorize`);
  for (const [key, value] of Object.entries({
    client_id: clientId,
    redirect_uri: REDIRECT,
    response_type: "code",
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    code_challenge_method: "S256",
    resource: RESOURCE,
    scope: "data:read offline_access",
    state: "app-state",
  })) {
    authorize.searchParams.set(key, value);
  }
  // Not signed in to the app: asked team or customer first.
  const start = await authGet(new Request(authorize));
  expect(start.status, await start.clone().text()).toBe(302);
  const choice = new URL(start.headers.get("location")!, ORIGIN);
  expect(choice.pathname).toBe("/oauth/connect");
  const oauthQuery = choice.search.slice(1);

  const found = await discover({ email });
  expect(found.companies.map((company) => company.displayName)).toEqual(["Acme Analytics"]);
  // Each result names the customer origin its sign-in is served from.
  expect(found.companies[0]!.host).toBe(
    new URL(customerEndpointOrigin(acme.production.endpointSlug)).host,
  );

  const started = await startRoute(
    browserPost(`${ORIGIN}/api/oauth/customer/start`, {
      oauthQuery,
      company: found.companies[0]!.id,
    }),
  );
  expect(started.status, await started.clone().text()).toBe(200);
  const handoff = new URL(((await started.json()) as { redirectTo: string }).redirectTo);
  expect(handoff.origin).toBe(customerEndpointOrigin(acme.production.endpointSlug));

  // The customer origin binds the sign-in to this browser and shows its consent screen.
  const consent = await customerRequest(acme.production, `${handoff.pathname}${handoff.search}`);
  expect(consent.status, await consent.clone().text()).toBe(200);
  const html = await consent.text();
  expect(html).toContain("Claude");
  const requestId = /name="request" value="([^"]+)"/.exec(html)![1]!;
  const cookie = consent.headers.get("set-cookie")!.split(";")[0]!;
  // The handoff token is spent.
  expect(
    (await customerRequest(acme.production, `${handoff.pathname}${handoff.search}`)).status,
  ).toBe(400);

  const confirmed = await customerRequest(acme.production, "/oauth/authorize/confirm", {
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      origin: customerEndpointOrigin(acme.production.endpointSlug),
      cookie,
    },
    body: new URLSearchParams({ request: requestId, decision: "allow" }).toString(),
  });
  expect(confirmed.status).toBe(303);
  const upstream = new URL(confirmed.headers.get("location")!);
  expect(`${upstream.origin}${upstream.pathname}`).toBe(provider.authorizationEndpoint);
  const code = `idp-code-${randomBytes(6).toString("hex")}`;
  issuedCodes.set(code, {
    nonce: upstream.searchParams.get("nonce")!,
    challenge: upstream.searchParams.get("code_challenge")!,
    claims,
  });
  const back = await customerRequest(
    acme.production,
    `/oauth/callback?${new URLSearchParams({ state: upstream.searchParams.get("state")!, code })}`,
    { headers: { cookie } },
  );
  expect(back.status).toBe(303);
  const returned = new URL(back.headers.get("location")!);
  expect(returned.searchParams.get("error"), returned.toString()).toBeNull();
  expect(returned.searchParams.get("state")).toBe("app-state");
  // The client is told the app's authorization server issued it, by the issuer
  // that server's own metadata names (RFC 9207): a client that checks `iss`
  // against it would refuse anything else, the bare origin included.
  const metadata = await authGet(
    new Request(`${ORIGIN}/api/auth/.well-known/oauth-authorization-server`),
  );
  const { issuer: advertised } = (await metadata.json()) as { issuer: string };
  expect(advertised).toBe(`${ORIGIN}/api/auth`);
  expect(returned.searchParams.get("iss")).toBe(advertised);
  const appCode = returned.searchParams.get("code")!;

  // The customer origin's token endpoint won't redeem an app code.
  const elsewhere = await customerRequest(acme.production, "/oauth/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      client_id: clientId,
      code: appCode,
      redirect_uri: REDIRECT,
      code_verifier: verifier,
    }).toString(),
  });
  expect(elsewhere.status).toBe(400);
  return { clientId, verifier, appCode };
}

async function redeem(clientId: string, verifier: string, code: string) {
  return authPost(
    new Request(`${ORIGIN}/api/auth/oauth2/token`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        client_id: clientId,
        code,
        redirect_uri: REDIRECT,
        code_verifier: verifier,
        resource: RESOURCE,
      }),
    }),
  );
}

async function signIn(claims: JWTPayload, email?: string) {
  const { clientId, verifier, appCode } = await connectAsCustomer(claims, email);
  const response = await redeem(clientId, verifier, appCode);
  expect(response.status, await response.clone().text()).toBe(200);
  return { clientId, tokens: (await response.json()) as Tokens };
}

function rpc(
  accessToken: string,
  method: string,
  params: unknown = {},
  headers: Record<string, string> = {},
) {
  return handleConnectorRequest(
    new Request(RESOURCE, {
      method: "POST",
      headers: {
        authorization: `Bearer ${accessToken}`,
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "mcp-protocol-version": "2025-06-18",
        ...headers,
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    }),
  );
}

async function toolNames(accessToken: string) {
  const response = await rpc(accessToken, "tools/list");
  expect(response.status, await response.clone().text()).toBe(200);
  return (
    (await response.json()) as { result: { tools: { name: string; inputSchema: unknown }[] } }
  ).result.tools;
}

function sentRequests() {
  return mocks.execute.mock.calls.map(
    (call) =>
      call[0].request as {
        /** Each seeded project has its own; the executor reads that project's release. */
        activationRevision: string;
        tenantId: string;
        principal: { subject: string };
        fieldVisibility?: {
          kind: string;
          datasets: Record<string, { dimensions: unknown; measures: unknown }>;
        };
      },
  );
}

// -- tests --------------------------------------------------------------------

describe("customers through the hypequery app (T6, real Postgres)", () => {
  it("gives a Northwind user Northwind's rows and permitted fields, and no management tools", async () => {
    const { tokens } = await signIn({ sub: "auth0|ann", org_id: "northwind" });
    expect(tokens.access_token).toMatch(/^hqmcu_/);
    expect(tokens.refresh_token).toMatch(/^hqmcr_/);
    expect(tokens.scope).toBe("data:read");

    const tools = await toolNames(tokens.access_token);
    expect(tools.map((tool) => tool.name)).toEqual([
      "list_datasets",
      "get_dataset_schema",
      "query_dataset",
      "hypequery_feedback",
    ]);
    expect(JSON.stringify(tools)).not.toContain('"project"');

    // The schema shows only the permission set's fields.
    const schema = await rpc(tokens.access_token, "tools/call", {
      name: "get_dataset_schema",
      arguments: { dataset: "orders" },
    });
    const schemaText = JSON.stringify(await schema.json());
    expect(schemaText).toContain("revenue");
    expect(schemaText).not.toContain("status");

    const called = await rpc(tokens.access_token, "tools/call", {
      name: "query_dataset",
      arguments: { dataset: "orders", measures: ["revenue"] },
    });
    expect(called.status, await called.clone().text()).toBe(200);
    const [sent] = sentRequests();
    expect(sent).toMatchObject({
      activationRevision: acme.production.revision,
      tenantId: "northwind",
    });
    expect(sent!.principal.subject).toMatch(/:auth0\|ann$/);
    expect(sent!.fieldVisibility?.kind).toBe("hypequery-field-visibility");
    expect(sent!.fieldVisibility?.datasets.orders).toMatchObject({
      dimensions: [],
      measures: ["revenue"],
    });

    // Management tools are refused by name.
    const management = await rpc(tokens.access_token, "tools/call", {
      name: "projects_list",
      arguments: {},
    });
    expect(JSON.stringify(await management.json())).toContain("Unknown tool");

    // The grant is audited as an app sign-in, without the subject.
    const audits = await db
      .select()
      .from(auditEvents)
      .where(eq(auditEvents.projectId, acme.production.id));
    const created = audits.filter((event) => event.action === "tenant_mcp.grant_created");
    expect(created.at(-1)?.metadata).toMatchObject({
      tenantKey: "northwind",
      via: "hypequery-app",
    });
    expect(JSON.stringify(created)).not.toContain("auth0|ann");
  });

  it("keeps two customers of the same company apart, whatever the arguments and headers say", async () => {
    const northwind = await signIn({ sub: "auth0|ann", org_id: "northwind" });
    const contoso = await signIn({ sub: "auth0|carl", org_id: "contoso" }, "carl@contoso.test");

    for (const [token, tenant] of [
      [northwind.tokens.access_token, "northwind"],
      [contoso.tokens.access_token, "contoso"],
    ] as const) {
      mocks.execute.mockClear();
      const other = tenant === "northwind" ? "contoso" : "northwind";
      const response = await rpc(
        token,
        "tools/call",
        {
          name: "query_dataset",
          arguments: {
            dataset: "orders",
            measures: ["revenue"],
            project: globex.production.slug,
            tenantId: other,
          },
        },
        { "x-hypequery-tenant-id": other },
      );
      expect(response.status).toBe(200);
      expect(sentRequests().length).toBeGreaterThan(0);
      for (const sent of sentRequests()) {
        expect(sent.tenantId).toBe(tenant);
        expect(sent.activationRevision).toBe(acme.production.revision);
      }
    }

    // App tokens work only on the app's /mcp, never on the customer origin's.
    const onOrigin = await customerRequest(acme.production, "/mcp", {
      method: "POST",
      headers: {
        authorization: `Bearer ${northwind.tokens.access_token}`,
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    expect(onOrigin.status).toBe(401);
  });

  it("gives each customer the all-customers note and only its own in list_datasets", async () => {
    const project = acme.production.id;
    const tenantId = async (tenantKey: string) => {
      const [row] = await db
        .select({ id: embedTenants.id })
        .from(embedTenants)
        .where(and(eq(embedTenants.projectId, project), eq(embedTenants.tenantKey, tenantKey)));
      return row!.id;
    };
    await writeAllCustomersNote(project, "Weeks start on Monday.");
    await writeTenantNote(
      project,
      await tenantId("northwind"),
      "Northwind's fiscal year ends in June.",
    );
    await writeTenantNote(project, await tenantId("contoso"), "Contoso reports in EUR.");
    // Another company's customer with the same key never reaches Acme's callers.
    await writeAllCustomersNote(globex.production.id, "Globex everyone.");
    await writeTenantNote(
      globex.production.id,
      (
        await db
          .select({ id: embedTenants.id })
          .from(embedTenants)
          .where(
            and(
              eq(embedTenants.projectId, globex.production.id),
              eq(embedTenants.tenantKey, "northwind"),
            ),
          )
      )[0]!.id,
      "Globex's Northwind.",
    );

    try {
      const northwind = await signIn({ sub: "auth0|ann", org_id: "northwind" });
      const contoso = await signIn({ sub: "auth0|carl", org_id: "contoso" }, "carl@contoso.test");
      const expected = {
        northwind:
          "All customers:\nWeeks start on Monday.\n\nThis customer:\nNorthwind's fiscal year ends in June.",
        contoso:
          "All customers:\nWeeks start on Monday.\n\nThis customer:\nContoso reports in EUR.",
      };
      // Twice round, so the second of each is served from a warm discovery cache.
      for (const [token, tenant] of [
        [northwind.tokens.access_token, "northwind"],
        [contoso.tokens.access_token, "contoso"],
        [northwind.tokens.access_token, "northwind"],
        [contoso.tokens.access_token, "contoso"],
      ] as const) {
        const other = tenant === "northwind" ? "contoso" : "northwind";
        const response = await rpc(
          token,
          "tools/call",
          { name: "list_datasets", arguments: { tenantId: other } },
          { "x-hypequery-tenant-id": other },
        );
        expect(response.status, await response.clone().text()).toBe(200);
        const body = (await response.json()) as {
          result: { structuredContent: { customerContext?: string } };
        };
        expect(body.result.structuredContent.customerContext).toBe(expected[tenant]);
        expect(JSON.stringify(body)).not.toContain(other === "contoso" ? "EUR" : "fiscal year");
        expect(JSON.stringify(body)).not.toContain("Globex");
      }

      // A customer with no note of its own gets what every customer gets.
      await writeTenantNote(project, await tenantId("contoso"), null);
      const inherited = await rpc(contoso.tokens.access_token, "tools/call", {
        name: "list_datasets",
        arguments: {},
      });
      expect(
        (
          (await inherited.json()) as {
            result: { structuredContent: { customerContext?: string } };
          }
        ).result.structuredContent.customerContext,
      ).toBe("All customers:\nWeeks start on Monday.");
    } finally {
      await writeAllCustomersNote(project, null);
      await writeAllCustomersNote(globex.production.id, null);
      await writeTenantNote(project, await tenantId("northwind"), null);
      await writeTenantNote(project, await tenantId("contoso"), null);
    }
  });

  it("never finds an unlisted company, answering as for one that doesn't exist", async () => {
    const unlisted = await discover({ name: "Globex" });
    const missing = await discover({ name: "Nonexistent Corp" });
    expect(unlisted).toEqual({ companies: [], hint: null });
    expect(missing).toEqual(unlisted);
    // By domain, only the listed company of the two that name it.
    expect(
      (await discover({ email: "ann@northwind.test" })).companies.map((c) => c.displayName),
    ).toEqual(["Acme Analytics"]);
    expect(await discover({ email: "ann@gmail.com" })).toEqual({
      companies: [],
      hint: "public-email",
    });
    // A prefix of the listed company finds it; a pattern doesn't widen the search.
    expect((await discover({ name: "acme an" })).companies).toHaveLength(1);
    expect((await discover({ name: "%%%" })).companies).toEqual([]);
    // An unlisted company can't be started by id either.
    const [globexListing] = await db
      .execute<{ id: string }>(
        // Raw read: discovery never returns this id.
        (await import("drizzle-orm"))
          .sql`SELECT id FROM customer_app_listing WHERE project_id = ${globex.production.id}`,
      )
      .then((result) => result.rows);
    // A valid request from a registered client, so the company is what's refused.
    const oauthQuery = new URLSearchParams({
      client_id: await registerClient(),
      redirect_uri: REDIRECT,
      response_type: "code",
      code_challenge: createHash("sha256").update("v".repeat(43)).digest("base64url"),
      code_challenge_method: "S256",
      resource: RESOURCE,
    }).toString();
    const refused = await startRoute(
      browserPost(`${ORIGIN}/api/oauth/customer/start`, {
        oauthQuery,
        company: globexListing!.id,
      }),
    );
    expect(refused.status, await refused.clone().text()).toBe(404);
    // The same request starts the listed company's sign-in.
    const [acmeListing] = await db
      .execute<{ id: string }>(
        (await import("drizzle-orm"))
          .sql`SELECT id FROM customer_app_listing WHERE project_id = ${acme.production.id}`,
      )
      .then((result) => result.rows);
    const allowed = await startRoute(
      browserPost(`${ORIGIN}/api/oauth/customer/start`, { oauthQuery, company: acmeListing!.id }),
    );
    expect(allowed.status, await allowed.clone().text()).toBe(200);
  });

  it("ends discovery when the company opts out, but not existing grants", async () => {
    const { tokens, clientId } = await signIn({ sub: "auth0|dana", org_id: "northwind" });
    const clientForLater = await registerClient();

    await list(acme.production, acme.ownerId, false, "Acme Analytics");
    try {
      expect(await discover({ email: "dana@northwind.test" })).toEqual({
        companies: [],
        hint: null,
      });
      expect(await discover({ name: "Acme" })).toEqual({ companies: [], hint: null });

      // A new sign-in from the app is refused, even with a known listing id.
      const [listing] = (
        await db.execute<{ id: string }>(
          (await import("drizzle-orm"))
            .sql`SELECT id FROM customer_app_listing WHERE project_id = ${acme.production.id}`,
        )
      ).rows;
      const oauthQuery = new URLSearchParams({
        client_id: clientForLater,
        redirect_uri: REDIRECT,
        response_type: "code",
        code_challenge: createHash("sha256").update("v".repeat(43)).digest("base64url"),
        code_challenge_method: "S256",
        resource: RESOURCE,
      }).toString();
      const refused = await startRoute(
        browserPost(`${ORIGIN}/api/oauth/customer/start`, { oauthQuery, company: listing!.id }),
      );
      expect(refused.status).toBe(404);

      // The existing grant still queries, and still refreshes.
      expect((await toolNames(tokens.access_token)).map((tool) => tool.name)).toContain(
        "query_dataset",
      );
      const refreshed = await authPost(
        new Request(`${ORIGIN}/api/auth/oauth2/token`, {
          method: "POST",
          headers: { "content-type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({
            grant_type: "refresh_token",
            client_id: clientId,
            refresh_token: tokens.refresh_token,
          }),
        }),
      );
      expect(refreshed.status, await refreshed.clone().text()).toBe(200);
      const renewed = (await refreshed.json()) as Tokens;
      expect((await rpc(renewed.access_token, "tools/list")).status).toBe(200);

      // An Admin revoking it is what ends it.
      const [grant] = await db
        .select({ id: tenantMcpGrants.id })
        .from(tenantMcpGrants)
        .where(eq(tenantMcpGrants.subject, "auth0|dana"));
      await revokeTenantMcpGrant(acme.production.id, grant!.id, userActor(acme.ownerId));
      expect((await rpc(renewed.access_token, "tools/list")).status).toBe(401);
    } finally {
      await list(acme.production, acme.ownerId, true, "Acme Analytics");
    }
    const audits = await db
      .select()
      .from(auditEvents)
      .where(eq(auditEvents.action, "customer_app.listing_changed"));
    expect(audits.some((event) => event.metadata.enabled === false)).toBe(true);
  });

  it("refuses a listing whose name or domain another organisation's listing already uses", async () => {
    const save = (displayName: string, discoveryDomains: string[], enabled = true) =>
      saveCustomerAppListing(
        globex.production.id,
        { enabled, displayName, discoveryDomains, expectedRevision: 1 },
        globex.ownerId,
      );
    // Acme is listed as "Acme Analytics" with northwind.test and contoso.test.
    expect(await save("  acme   ANALYTICS ", [])).toEqual({
      status: "taken",
      displayName: true,
      domains: [],
    });
    expect(await save("Globex Insights", ["Northwind.test", "globex-customer.test"])).toEqual({
      status: "taken",
      displayName: false,
      domains: ["northwind.test"],
    });
    // Nothing was written: Globex is still unlisted at its first revision.
    const [unchanged] = await db
      .select({ enabled: customerAppListings.enabled, revision: customerAppListings.revision })
      .from(customerAppListings)
      .where(eq(customerAppListings.projectId, globex.production.id));
    expect(unchanged).toEqual({ enabled: false, revision: 1 });
    expect((await discover({ email: "ann@northwind.test" })).companies).toHaveLength(1);
    // Unlisted, a row claims nothing, so the same values save while it stays off.
    const off = await save("Acme Analytics", ["northwind.test"], false);
    expect(off.status).toBe("saved");
    // Its own name and domains list it; then Acme can't take those.
    const listedGlobex = await saveCustomerAppListing(
      globex.production.id,
      {
        enabled: true,
        displayName: "Globex Insights",
        discoveryDomains: ["globex-customer.test"],
        expectedRevision: 2,
      },
      globex.ownerId,
    );
    expect(listedGlobex.status).toBe("saved");
    try {
      expect(
        await saveCustomerAppListing(
          acme.production.id,
          {
            enabled: true,
            displayName: "Acme Analytics",
            discoveryDomains: ["northwind.test", "contoso.test", "globex-customer.test"],
            expectedRevision: listingRevision,
          },
          acme.ownerId,
        ),
      ).toEqual({ status: "taken", displayName: false, domains: ["globex-customer.test"] });
      // Acme's own listing is no conflict with itself.
      await list(acme.production, acme.ownerId, true, "Acme Analytics");
    } finally {
      // Back to unlisted with the suite's original values, for the other tests.
      const restored = await saveCustomerAppListing(
        globex.production.id,
        {
          enabled: false,
          displayName: "Globex Insights",
          discoveryDomains: ["northwind.test", "contoso.test"],
          expectedRevision: 3,
        },
        globex.ownerId,
      );
      expect(restored.status).toBe("saved");
    }
  });

  it("refuses an app code twice, and to the wrong verifier", async () => {
    const { clientId, verifier, appCode } = await connectAsCustomer({
      sub: "auth0|eve",
      org_id: "northwind",
    });
    expect((await redeem(clientId, "x".repeat(43), appCode)).status).toBe(400);
    // Spent by the failed attempt.
    expect((await redeem(clientId, verifier, appCode)).status).toBe(400);
  });

  it("checks a confidential client's secret through Better Auth", async () => {
    const registration = await authPost(
      new Request(`${ORIGIN}/api/auth/oauth2/register`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          client_name: "Confidential",
          redirect_uris: ["https://client.example/callback"],
          token_endpoint_auth_method: "client_secret_post",
          grant_types: ["authorization_code", "refresh_token"],
          response_types: ["code"],
        }),
      }),
    );
    expect(registration.status, await registration.clone().text()).toBe(201);
    const { client_id: clientId, client_secret: secret } = (await registration.json()) as {
      client_id: string;
      client_secret: string;
    };
    clientIds.push(clientId);
    const presented = (clientSecret: string | null) => ({
      clientId,
      clientSecret,
      method: clientSecret === null ? ("none" as const) : ("client_secret_post" as const),
    });
    expect(await authenticateAppClient(presented(secret))).toBe(true);
    expect(await authenticateAppClient(presented(`${secret}x`))).toBe(false);
    expect(await authenticateAppClient(presented(null))).toBe(false);
  });

  // The default method, and what a client registered without one gets. Better
  // Auth reads Basic credentials from the request, not the body.
  it("checks a client_secret_basic client's secret through Better Auth", async () => {
    const registration = await authPost(
      new Request(`${ORIGIN}/api/auth/oauth2/register`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          client_name: "Confidential Basic",
          redirect_uris: ["https://client.example/callback"],
          token_endpoint_auth_method: "client_secret_basic",
          grant_types: ["authorization_code", "refresh_token"],
          response_types: ["code"],
        }),
      }),
    );
    expect(registration.status, await registration.clone().text()).toBe(201);
    const { client_id: clientId, client_secret: secret } = (await registration.json()) as {
      client_id: string;
      client_secret: string;
    };
    clientIds.push(clientId);
    const presented = (clientSecret: string) => ({
      clientId,
      clientSecret,
      method: "client_secret_basic" as const,
    });
    expect(await authenticateAppClient(presented(secret))).toBe(true);
    expect(await authenticateAppClient(presented(`${secret}x`))).toBe(false);
    // Presented the wrong way for its registration.
    expect(
      await authenticateAppClient({ clientId, clientSecret: secret, method: "client_secret_post" }),
    ).toBe(false);
  });
});

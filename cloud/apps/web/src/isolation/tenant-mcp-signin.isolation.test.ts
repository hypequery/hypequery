import { createHash, randomBytes } from "node:crypto";
import { and, eq, isNull } from "drizzle-orm";
import { Client } from "pg";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT, type JWTPayload } from "jose";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Tenant MCP sign-in, end to end against a real Postgres: a tenant's user
 * connects an MCP client to the customer origin, signs in through the
 * customer's own (mocked) OpenID provider, and queries as themselves; then
 * refresh, reuse, revocation and tenant changes. Only the provider's HTTP
 * endpoints, its key set and the executor are stand-ins.
 */

const providerKeys = await generateKeyPair("RS256");
const jwks = {
  keys: [{ ...(await exportJWK(providerKeys.publicKey)), kid: "idp-1", alg: "RS256" }],
};

const mocks = vi.hoisted(() => ({
  tokenEndpoint: vi.fn(),
  fetchDocument: vi.fn(),
  execute: vi.fn(),
}));

vi.mock("@/lib/embed-jwt/jwks", () => ({
  embedJwksCache: () => createLocalJWKSet(jwks),
  checkJwks: async () => ({ keyCount: 1 }),
}));
vi.mock("@/lib/http/public-https-get", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/http/public-https-get")>()),
  publicHttpsRequest: mocks.tokenEndpoint,
  publicHttpsGet: mocks.fetchDocument,
}));
vi.mock("@/lib/execution/inflight-executions", () => ({
  invokeExecutionServiceShared: mocks.execute,
}));
// CI names a KMS key but has no AWS credentials; this suite tests what is
// stored and checked, not KMS, so secrets go through the local cipher.
vi.mock("@/lib/secrets/runtime-cipher", async () => {
  const { localSecretCipherFromEnvironment } = await import("@/lib/secrets/cipher");
  const cipher = localSecretCipherFromEnvironment({
    CLICKHOUSE_CREDENTIAL_KEYS: JSON.stringify({ "1": Buffer.alloc(32, 7).toString("base64") }),
    CLICKHOUSE_CREDENTIAL_CURRENT_KEY_VERSION: "1",
  });
  return { secretCipherForRuntime: () => cipher };
});

import {
  GET as gatewayGet,
  POST as gatewayPost,
} from "@/app/api/customer-gateway/[[...path]]/route";
import { db } from "@/db";
import {
  auditEvents,
  embedSettings,
  gatewayRequestLogs,
  tenantMcpClients,
  tenantMcpGrants,
  tenantMcpTokens,
} from "@/db/schema";
import { apiKeyActor, userActor } from "@/lib/audit/events";
import {
  createEmbedPermissionSet,
  createEmbedTenant,
  listEmbedTenants,
  updateEmbedTenant,
} from "@/lib/embed-access/store";
import { saveEmbedJwtIssuer } from "@/lib/embed-jwt/store";
import { customerEndpointOrigin } from "@/lib/endpoints/customer-host";
import { authorizeMcpRequest } from "@/lib/mcp/authorization";
import { syncTenants } from "@/lib/customer-access/tenant-service";
import {
  authenticateAppTenantMcpAccessToken,
  authenticateTenantMcpAccessToken,
  issueTenantMcpTokens,
  listTenantMcpGrants,
  revokeTenantMcpGrant,
  revokeTenantMcpGrantsForTenant,
  revokeTenantMcpTokenFamily,
} from "@/lib/tenant-mcp/grant-store";
import { hashTenantMcpSecret } from "@/lib/tenant-mcp/tokens";
import { MAX_TENANT_MCP_CLIENTS } from "@/lib/tenant-mcp/client-store";
import {
  deleteEmbedOidcClient,
  readEmbedOidcClient,
  saveEmbedOidcClient,
} from "@/lib/tenant-mcp/oidc-client-store";
import {
  purgeIsolationRows,
  seedOrganisation,
  type SeededProject,
  type SeededOrganisation,
} from "./fixtures";

const ISSUER = "https://acme.eu.auth0.com/";
const UPSTREAM_CLIENT = "cloud-at-acme";
const REDIRECT = "http://127.0.0.1:33418/callback";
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
const origins = new Map<string, string>();

/** What the mocked provider has issued: codes to the nonce, challenge and claims they carry. */
const issuedCodes = new Map<
  string,
  { nonce: string; challenge: string; claims: JWTPayload; refreshToken: string | null }
>();
const provider_ = {
  refuseRefresh: false,
  refreshClaims: null as JWTPayload | null,
};

async function idToken(claims: JWTPayload) {
  return new SignJWT({ org_id: "northwind", email: "ann@northwind.test", ...claims })
    .setProtectedHeader({ alg: "RS256", kid: "idp-1" })
    .setIssuer(ISSUER)
    .setAudience(UPSTREAM_CLIENT)
    .setSubject(typeof claims.sub === "string" ? claims.sub : "auth0|ann")
    .setIssuedAt()
    .setExpirationTime("10m")
    .sign(providerKeys.privateKey);
}

beforeAll(async () => {
  vi.stubEnv(
    "CLICKHOUSE_CREDENTIAL_KEYS",
    JSON.stringify({ 1: Buffer.alloc(32, 7).toString("base64") }),
  );
  vi.stubEnv("CLICKHOUSE_CREDENTIAL_CURRENT_KEY_VERSION", "1");
  await purgeIsolationRows();
  acme = await seedOrganisation("tenant-signin");
  globex = await seedOrganisation("tenant-signin-other");
  for (const project of [acme.production, acme.staging, globex.production]) {
    origins.set(project.id, customerEndpointOrigin(project.endpointSlug));
  }
  for (const project of [acme.production, globex.production]) {
    const set = await createEmbedPermissionSet(project.id, {
      name: "viewer",
      label: "Viewer",
      datasets: { orders: { dimensions: "*", measures: "*" } },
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
      acme.ownerId,
    );
    expect(
      await saveEmbedOidcClient(
        project.id,
        { issuer: ISSUER, clientId: UPSTREAM_CLIENT, clientSecret: "upstream-secret" },
        provider,
        acme.ownerId,
      ),
    ).toMatchObject({ issuer: ISSUER });
    await createEmbedTenant(project.id, {
      tenantKey: "northwind",
      displayName: "Northwind",
      enabled: true,
    });
    await createEmbedTenant(project.id, {
      tenantKey: "contoso",
      displayName: "Contoso",
      enabled: true,
    });
  }
});

afterAll(async () => {
  vi.unstubAllEnvs();
  await purgeIsolationRows();
});

beforeEach(() => {
  provider_.refuseRefresh = false;
  provider_.refreshClaims = null;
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
  mocks.fetchDocument.mockReset();
  // The customer's token endpoint: checks the app's client, PKCE and the code.
  mocks.tokenEndpoint.mockReset();
  mocks.tokenEndpoint.mockImplementation(
    async (url: string, options: { body: string; headers: Record<string, string> }) => {
      expect(url).toBe(provider.tokenEndpoint);
      expect(options.headers.Authorization).toBe(
        `Basic ${Buffer.from(`${UPSTREAM_CLIENT}:upstream-secret`).toString("base64")}`,
      );
      const form = new URLSearchParams(options.body);
      if (form.get("grant_type") === "refresh_token") {
        if (provider_.refuseRefresh) {
          return { status: 400, body: JSON.stringify({ error: "invalid_grant" }) };
        }
        return {
          status: 200,
          body: JSON.stringify({
            refresh_token: `idp-rt-${randomBytes(4).toString("hex")}`,
            ...(provider_.refreshClaims
              ? { id_token: await idToken(provider_.refreshClaims) }
              : {}),
          }),
        };
      }
      const issued = issuedCodes.get(form.get("code") ?? "");
      const verifier = form.get("code_verifier") ?? "";
      if (
        !issued ||
        createHash("sha256").update(verifier).digest("base64url") !== issued.challenge ||
        form.get("redirect_uri")?.endsWith("/oauth/callback") !== true
      ) {
        return { status: 400, body: JSON.stringify({ error: "invalid_grant" }) };
      }
      issuedCodes.delete(form.get("code")!);
      return {
        status: 200,
        body: JSON.stringify({
          id_token: await idToken({ nonce: issued.nonce, ...issued.claims }),
          ...(issued.refreshToken ? { refresh_token: issued.refreshToken } : {}),
        }),
      };
    },
  );
});

// -- helpers ------------------------------------------------------------------

function hostOf(project: SeededProject) {
  return new URL(origins.get(project.id)!).host;
}

function customerRequest(
  project: SeededProject,
  path: string,
  init: { method?: string; headers?: Record<string, string>; body?: string } = {},
) {
  const parts = path.split("?")[0]!.split("/").filter(Boolean);
  const request = new Request(`${origins.get(project.id)}${path}`, {
    method: init.method ?? "GET",
    headers: { host: hostOf(project), ...init.headers },
    ...(init.body === undefined ? {} : { body: init.body }),
  });
  const context = { params: Promise.resolve({ path: parts }) };
  return (init.method ?? "GET") === "GET"
    ? gatewayGet(request, context)
    : gatewayPost(request, context);
}

function form(body: Record<string, string>) {
  return {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(body).toString(),
  };
}

async function register(project: SeededProject, body: Record<string, unknown> = {}) {
  const response = await customerRequest(project, "/oauth/register", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ client_name: "Claude", redirect_uris: [REDIRECT], ...body }),
  });
  expect(response.status, await response.clone().text()).toBe(201);
  return (await response.json()) as { client_id: string; client_secret?: string };
}

type Started = {
  readonly requestId: string;
  readonly cookie: string;
  readonly verifier: string;
};

async function startAuthorization(
  project: SeededProject,
  clientId: string,
  overrides: Record<string, string> = {},
): Promise<Started> {
  const verifier = randomBytes(32).toString("base64url");
  const query = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: REDIRECT,
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    code_challenge_method: "S256",
    state: "client-state",
    resource: `${origins.get(project.id)}/mcp`,
    ...overrides,
  });
  const response = await customerRequest(project, `/oauth/authorize?${query}`);
  expect(response.status, await response.clone().text()).toBe(200);
  const html = await response.text();
  const requestId = /name="request" value="([^"]+)"/.exec(html)![1]!;
  const cookie = response.headers.get("set-cookie")!.split(";")[0]!;
  expect(cookie.startsWith(`__Host-hqmcb_${requestId}=`)).toBe(true);
  expect(response.headers.get("content-security-policy")).toContain("default-src 'none'");
  return { requestId, cookie, verifier };
}

/** The consent click: returns where the browser goes next. */
async function confirm(project: SeededProject, started: Started, decision = "allow") {
  const response = await customerRequest(project, "/oauth/authorize/confirm", {
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      origin: origins.get(project.id)!,
      cookie: started.cookie,
    },
    body: new URLSearchParams({ request: started.requestId, decision }).toString(),
  });
  return response;
}

/** The provider authenticates the user and sends the browser back with a code. */
function providerSignsIn(
  location: string,
  claims: JWTPayload = {},
  refreshToken: string | null = "idp-rt-0",
) {
  const url = new URL(location);
  expect(`${url.origin}${url.pathname}`).toBe(provider.authorizationEndpoint);
  expect(url.searchParams.get("client_id")).toBe(UPSTREAM_CLIENT);
  expect(url.searchParams.get("code_challenge_method")).toBe("S256");
  expect(url.searchParams.get("scope")).toBe("openid profile email offline_access");
  const code = `idp-code-${randomBytes(6).toString("hex")}`;
  issuedCodes.set(code, {
    nonce: url.searchParams.get("nonce")!,
    challenge: url.searchParams.get("code_challenge")!,
    claims,
    refreshToken,
  });
  return { state: url.searchParams.get("state")!, code };
}

async function callback(project: SeededProject, cookie: string, state: string, code: string) {
  return customerRequest(project, `/oauth/callback?${new URLSearchParams({ state, code })}`, {
    headers: { cookie },
  });
}

async function redeem(
  project: SeededProject,
  clientId: string,
  code: string,
  verifier: string,
  overrides: Record<string, string> = {},
) {
  return customerRequest(
    project,
    "/oauth/token",
    form({
      grant_type: "authorization_code",
      client_id: clientId,
      code,
      redirect_uri: REDIRECT,
      code_verifier: verifier,
      ...overrides,
    }),
  );
}

type Tokens = { access_token: string; refresh_token: string; expires_in: number };

/** A full sign-in: register, consent, the provider, the callback and the code exchange. */
async function signIn(
  project: SeededProject = acme.production,
  claims: JWTPayload = {},
  clientId?: string,
  upstreamRefreshToken: string | null = "idp-rt-0",
): Promise<{ tokens: Tokens; clientId: string }> {
  const client = clientId ?? (await register(project)).client_id;
  const started = await startAuthorization(project, client);
  const consented = await confirm(project, started);
  expect(consented.status).toBe(303);
  const { state, code } = providerSignsIn(
    consented.headers.get("location")!,
    claims,
    upstreamRefreshToken,
  );
  const returned = await callback(project, started.cookie, state, code);
  expect(returned.status).toBe(303);
  const back = new URL(returned.headers.get("location")!);
  expect(back.searchParams.get("error"), back.toString()).toBeNull();
  expect(back.searchParams.get("state")).toBe("client-state");
  expect(back.searchParams.get("iss")).toBe(origins.get(project.id));
  const exchanged = await redeem(project, client, back.searchParams.get("code")!, started.verifier);
  expect(exchanged.status, await exchanged.clone().text()).toBe(200);
  return { tokens: (await exchanged.json()) as Tokens, clientId: client };
}

function refresh(project: SeededProject, clientId: string, refreshToken: string) {
  return customerRequest(
    project,
    "/oauth/token",
    form({ grant_type: "refresh_token", client_id: clientId, refresh_token: refreshToken }),
  );
}

function mcpAuthorize(project: SeededProject, accessToken: string, tenant?: string) {
  return authorizeMcpRequest(
    new Request(`${origins.get(project.id)}/mcp`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${accessToken}`,
        ...(tenant ? { "x-hypequery-tenant-id": tenant } : {}),
      },
    }),
    project.target,
  );
}

async function rpc(
  project: SeededProject,
  accessToken: string,
  body: Record<string, unknown>,
  session?: string,
) {
  return customerRequest(project, "/mcp", {
    method: "POST",
    headers: {
      authorization: `Bearer ${accessToken}`,
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      ...(session ? { "mcp-session-id": session } : {}),
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, ...body }),
  });
}

// -- tests --------------------------------------------------------------------

describe("tenant MCP sign-in (real Postgres)", () => {
  it("publishes the tenant authorization server on the customer origin", async () => {
    const resource = await customerRequest(
      acme.production,
      "/.well-known/oauth-protected-resource/mcp",
    );
    const origin = origins.get(acme.production.id)!;
    expect(await resource.json()).toMatchObject({
      resource: `${origin}/mcp`,
      authorization_servers: [origin],
    });
    const metadata = await customerRequest(
      acme.production,
      "/.well-known/oauth-authorization-server",
    );
    expect(await metadata.json()).toMatchObject({
      issuer: origin,
      authorization_endpoint: `${origin}/oauth/authorize`,
      token_endpoint: `${origin}/oauth/token`,
      registration_endpoint: `${origin}/oauth/register`,
      code_challenge_methods_supported: ["S256"],
    });
    // Without OIDC sign-in, staging keeps the app's server and serves no tenant one.
    const staging = await customerRequest(
      acme.staging,
      "/.well-known/oauth-protected-resource/mcp",
    );
    expect(
      ((await staging.json()) as { authorization_servers: string[] }).authorization_servers,
    ).toEqual(["http://localhost:3000/api/auth"]);
    expect(
      (await customerRequest(acme.staging, "/.well-known/oauth-authorization-server")).status,
    ).toBe(404);
  });

  it("lets a Northwind user sign in with Acme's login and query only as Northwind", async () => {
    const { tokens } = await signIn();
    expect(tokens.access_token).toMatch(/^hqmcu_/);
    expect(tokens.refresh_token).toMatch(/^hqmcr_/);
    expect(tokens.expires_in).toBe(600);

    const outcome = await mcpAuthorize(acme.production, tokens.access_token);
    if (!outcome.ok) throw new Error(outcome.reason);
    expect(outcome.context).toMatchObject({
      projectId: acme.production.id,
      tenantId: "northwind",
      endUser: { subject: "auth0|ann", constraints: [] },
    });
    const credentialId =
      outcome.context.actor.kind === "credential" ? outcome.context.actor.credentialId : "";

    // Through the customer origin's /mcp, as an MCP client would.
    const initialized = await rpc(acme.production, tokens.access_token, {
      method: "initialize",
      params: {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "isolation", version: "1" },
      },
    });
    expect(initialized.status, await initialized.clone().text()).toBe(200);
    const session = initialized.headers.get("mcp-session-id")!;
    const called = await rpc(
      acme.production,
      tokens.access_token,
      {
        method: "tools/call",
        params: { name: "query_dataset", arguments: { dataset: "orders", measures: ["revenue"] } },
      },
      session,
    );
    expect(called.status, await called.clone().text()).toBe(200);
    const sent = mocks.execute.mock.calls[0]![0].request as {
      tenantId: string;
      principal: { subject: string };
      fieldVisibility?: { kind: string; datasets: Record<string, unknown> };
    };
    expect(sent.tenantId).toBe("northwind");
    expect(sent.principal.subject).toBe(`embed:${credentialId}:auth0|ann`);
    // The permission set crosses to the executor, which enforces it.
    expect(sent.fieldVisibility?.kind).toBe("hypequery-field-visibility");
    expect(Object.keys(sent.fieldVisibility?.datasets ?? {})).toEqual(["orders"]);

    // The request log names the credential and tenant, never the user.
    const [log] = await db
      .select()
      .from(gatewayRequestLogs)
      .where(eq(gatewayRequestLogs.projectId, acme.production.id));
    expect(log).toMatchObject({
      actorKind: "credential",
      actorId: credentialId,
      tenantId: "northwind",
    });
    expect(JSON.stringify(log)).not.toContain("auth0|ann");

    // Signing in was audited, without the subject.
    const audits = await db
      .select()
      .from(auditEvents)
      .where(eq(auditEvents.action, "tenant_mcp.grant_created"));
    expect(audits.length).toBeGreaterThan(0);
    expect(JSON.stringify(audits)).not.toContain("auth0|ann");

    // Nothing is stored in a form that could be presented.
    const stored = JSON.stringify(await db.select().from(tenantMcpTokens));
    expect(stored).not.toContain(tokens.access_token);
    expect(stored).not.toContain(tokens.refresh_token);
    const grants = JSON.stringify(await db.select().from(tenantMcpGrants));
    expect(grants).not.toContain("idp-rt-0");
  });

  it("refuses its tokens anywhere but this project's customer origin, and other tenants", async () => {
    const { tokens, clientId } = await signIn();
    // A tenant header can only repeat the token's tenant.
    expect(await mcpAuthorize(acme.production, tokens.access_token, "contoso")).toMatchObject({
      ok: false,
      reason: "tenant-forbidden",
      // Only the owning project's Logs see the cause.
      refusal: { code: "HQ_CLOUD_ACCESS_TENANT_HEADER_MISMATCH" },
    });
    expect((await mcpAuthorize(acme.staging, tokens.access_token)).ok).toBe(false);
    expect((await mcpAuthorize(globex.production, tokens.access_token)).ok).toBe(false);
    // Nor is it an app token: the app's /mcp takes only grants the app's sign-in issued.
    expect(await authenticateAppTenantMcpAccessToken(tokens.access_token)).toBeNull();
    expect(
      await authenticateTenantMcpAccessToken(tokens.access_token, acme.production.target),
    ).toMatchObject({ projectId: acme.production.id, tenantKey: "northwind" });
    expect(
      await authenticateTenantMcpAccessToken(tokens.access_token, globex.production.target),
    ).toBeNull();
    // The app-origin gateway URL is the members' one; it doesn't take these tokens.
    const cloudOrigin = await authorizeMcpRequest(
      new Request(`https://app.hypequery.test/api/gateway/${acme.production.protocolName}/mcp`, {
        method: "POST",
        headers: { authorization: `Bearer ${tokens.access_token}` },
      }),
      acme.production.target,
    );
    expect(cloudOrigin.ok).toBe(false);
    // Nor does REST on the customer origin.
    const rest = await customerRequest(acme.production, "/api/analytics/datasets/orders/query", {
      method: "POST",
      headers: {
        authorization: `Bearer ${tokens.access_token}`,
        "content-type": "application/json",
      },
      body: "{}",
    });
    // Not a gateway credential, so it is treated as an unauthenticated caller.
    expect(rest.status).toBe(403);
    // Another project's token endpoint knows neither the client nor the token.
    expect((await refresh(globex.production, clientId, tokens.refresh_token)).status).toBe(400);
    expect((await refresh(acme.production, clientId, tokens.refresh_token)).status).toBe(200);
  });

  it("binds sign-in to the consenting browser, PKCE, the redirect URI and single use", async () => {
    const { client_id: clientId } = await register(acme.production);
    // An unregistered redirect is shown an error here, never redirected to.
    const query = (redirect: string) =>
      new URLSearchParams({
        response_type: "code",
        client_id: clientId,
        redirect_uri: redirect,
        code_challenge: "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
        code_challenge_method: "S256",
      });
    const open = await customerRequest(
      acme.production,
      `/oauth/authorize?${query("https://evil.example/cb")}`,
    );
    expect(open.status).toBe(400);
    expect(open.headers.get("location")).toBeNull();
    // PKCE is required.
    const plain = await customerRequest(
      acme.production,
      `/oauth/authorize?${new URLSearchParams({ response_type: "code", client_id: clientId, redirect_uri: REDIRECT, code_challenge: "x".repeat(43), code_challenge_method: "plain" })}`,
    );
    expect(new URL(plain.headers.get("location")!).searchParams.get("error")).toBe(
      "invalid_request",
    );

    const started = await startAuthorization(acme.production, clientId);
    // Another site can't submit the consent, and a link without the cookie can't skip it.
    const crossSite = await customerRequest(acme.production, "/oauth/authorize/confirm", {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        origin: "https://evil.example",
        cookie: started.cookie,
      },
      body: new URLSearchParams({ request: started.requestId, decision: "allow" }).toString(),
    });
    expect(crossSite.status).toBe(400);
    expect(
      (await confirm(acme.production, { ...started, cookie: "__Host-hqmcb_x=y" })).status,
    ).toBe(400);
    const consented = await confirm(acme.production, started);
    expect(consented.status).toBe(303);
    // Consent is single-use.
    expect((await confirm(acme.production, started)).status).toBe(400);

    const { state, code } = providerSignsIn(consented.headers.get("location")!);
    // The callback needs the browser that consented.
    expect((await callback(acme.production, "__Host-hqmcb_x=y", state, code)).status).toBe(400);
    const returned = await callback(acme.production, started.cookie, state, code);
    expect(returned.status).toBe(303);
    // And runs once.
    expect((await callback(acme.production, started.cookie, state, code)).status).toBe(400);
    const ours = new URL(returned.headers.get("location")!).searchParams.get("code")!;

    // A wrong verifier fails, and spends the code.
    const wrong = await redeem(acme.production, clientId, ours, "w".repeat(43));
    expect(await wrong.json()).toMatchObject({ error: "invalid_grant" });
    expect((await redeem(acme.production, clientId, ours, started.verifier)).status).toBe(400);
  });

  it("refuses a code for another redirect URI or client", async () => {
    const { client_id: clientId } = await register(acme.production);
    const other = await register(acme.production);
    for (const [overrides, expected] of [
      [{ redirect_uri: "http://127.0.0.1:1/other" }, "invalid_grant"],
      [{ client_id: other.client_id }, "invalid_client"],
    ] as const) {
      const started = await startAuthorization(acme.production, clientId);
      const consented = await confirm(acme.production, started);
      const { state, code } = providerSignsIn(consented.headers.get("location")!);
      const returned = await callback(acme.production, started.cookie, state, code);
      const ours = new URL(returned.headers.get("location")!).searchParams.get("code")!;
      const response = await redeem(acme.production, clientId, ours, started.verifier, overrides);
      expect(((await response.json()) as { error: string }).error).toBe(expected);
    }
  });

  it("supports confidential clients and client ID metadata documents", async () => {
    const confidential = await register(acme.production, {
      token_endpoint_auth_method: "client_secret_post",
    });
    expect(confidential.client_secret).toMatch(/^hqmcs_/);
    const started = await startAuthorization(acme.production, confidential.client_id);
    const consented = await confirm(acme.production, started);
    const { state, code } = providerSignsIn(consented.headers.get("location")!);
    const returned = await callback(acme.production, started.cookie, state, code);
    const ours = new URL(returned.headers.get("location")!).searchParams.get("code")!;
    // Without its secret the code is refused (and spent).
    expect(
      (await redeem(acme.production, confidential.client_id, ours, started.verifier)).status,
    ).toBe(401);

    const documentUrl = "https://client.example/oauth/client.json";
    mocks.fetchDocument.mockImplementation(async (url: string) => {
      expect(url).toBe(documentUrl);
      return JSON.stringify({
        client_id: documentUrl,
        client_name: "Example agent",
        redirect_uris: [REDIRECT],
      });
    });
    const { tokens } = await signIn(acme.production, {}, documentUrl);
    expect((await mcpAuthorize(acme.production, tokens.access_token)).ok).toBe(true);
    // A document that doesn't name itself is no client.
    mocks.fetchDocument.mockImplementation(async () =>
      JSON.stringify({ client_id: "https://other.example/c.json", redirect_uris: [REDIRECT] }),
    );
    const refused = await customerRequest(
      acme.production,
      `/oauth/authorize?${new URLSearchParams({ client_id: documentUrl, redirect_uri: REDIRECT })}`,
    );
    expect(refused.status).toBe(400);
  });

  it("rotates refresh tokens and ends the family when one is reused", async () => {
    const { tokens, clientId } = await signIn();
    const first = await refresh(acme.production, clientId, tokens.refresh_token);
    expect(first.status).toBe(200);
    const renewed = (await first.json()) as Tokens;
    expect(renewed.refresh_token).not.toBe(tokens.refresh_token);
    expect((await mcpAuthorize(acme.production, renewed.access_token)).ok).toBe(true);

    // The old refresh token again: someone has a copy.
    const reused = await refresh(acme.production, clientId, tokens.refresh_token);
    expect(await reused.json()).toMatchObject({ error: "invalid_grant" });
    expect((await mcpAuthorize(acme.production, renewed.access_token)).ok).toBe(false);
    expect((await refresh(acme.production, clientId, renewed.refresh_token)).status).toBe(400);
    // Another client can't refresh it either.
    const { tokens: other } = await signIn();
    const stranger = await register(acme.production);
    expect((await refresh(acme.production, stranger.client_id, other.refresh_token)).status).toBe(
      401,
    );
  });

  it("stops renewing when Acme's login stops, or the user's organisation changes", async () => {
    const { tokens, clientId } = await signIn();
    provider_.refuseRefresh = true;
    const refused = await refresh(acme.production, clientId, tokens.refresh_token);
    expect(await refused.json()).toMatchObject({ error: "invalid_grant" });
    // The grant is gone, including the access token still within its ten minutes.
    expect((await mcpAuthorize(acme.production, tokens.access_token)).ok).toBe(false);

    provider_.refuseRefresh = false;
    const again = await signIn();
    provider_.refreshClaims = { org_id: "contoso" };
    const moved = await refresh(acme.production, again.clientId, again.tokens.refresh_token);
    expect(await moved.json()).toMatchObject({ error: "invalid_grant" });
    expect((await mcpAuthorize(acme.production, again.tokens.access_token)).ok).toBe(false);
  });

  it("without a provider refresh token, has the user sign in again after twelve hours", async () => {
    const { tokens, clientId } = await signIn(
      acme.production,
      { sub: "auth0|eve" },
      undefined,
      null,
    );
    const first = await refresh(acme.production, clientId, tokens.refresh_token);
    expect(first.status).toBe(200);
    // Nothing to renew against at the provider, so it isn't asked.
    expect(
      mocks.tokenEndpoint.mock.calls.some(([, options]) =>
        String((options as { body: string }).body).includes("grant_type=refresh_token"),
      ),
    ).toBe(false);
    await db
      .update(tenantMcpGrants)
      .set({ authenticatedAt: new Date(Date.now() - 13 * 60 * 60 * 1_000) })
      .where(eq(tenantMcpGrants.subject, "auth0|eve"));
    const late = await refresh(
      acme.production,
      clientId,
      ((await first.json()) as Tokens).refresh_token,
    );
    expect(await late.json()).toMatchObject({ error: "invalid_grant" });
  });

  it("applies the tenant registry at sign-in", async () => {
    // Automatic registration: a new organisation is registered on first sign-in.
    const { tokens } = await signIn(acme.production, { org_id: "initech", sub: "auth0|ivy" });
    expect((await mcpAuthorize(acme.production, tokens.access_token)).ok).toBe(true);
    expect((await listEmbedTenants(acme.production.id)).map((t) => t.tenantKey)).toContain(
      "initech",
    );
    // "Only registered customers": an unknown one is refused, and stays unknown.
    await db
      .insert(embedSettings)
      .values({ projectId: globex.production.id, tenantRegistration: "listed" });
    const { client_id: clientId } = await register(globex.production);
    const started = await startAuthorization(globex.production, clientId);
    const consented = await confirm(globex.production, started);
    const { state, code } = providerSignsIn(consented.headers.get("location")!, {
      org_id: "umbrella",
    });
    const returned = await callback(globex.production, started.cookie, state, code);
    expect(new URL(returned.headers.get("location")!).searchParams.get("error")).toBe(
      "access_denied",
    );
    expect((await listEmbedTenants(globex.production.id)).map((t) => t.tenantKey)).not.toContain(
      "umbrella",
    );
  });
  it("keeps registration open once unused clients fill the cap", async () => {
    const project = globex.production;
    const { clientId: used } = await signIn(project, { org_id: "northwind" });
    const dayAgo = new Date(Date.now() - 25 * 60 * 60 * 1_000);
    const fill = (createdAt: Date) =>
      db.insert(tenantMcpClients).values(
        Array.from({ length: MAX_TENANT_MCP_CLIENTS }, (_, i) => ({
          id: `hqmci_flood_${createdAt.getTime()}_${i}`,
          projectId: project.id,
          clientName: "flood",
          redirectUris: [REDIRECT],
          tokenEndpointAuthMethod: "none" as const,
          createdAt,
        })),
      );
    await db
      .update(tenantMcpClients)
      .set({ createdAt: dayAgo })
      .where(eq(tenantMcpClients.projectId, project.id));
    await fill(dayAgo);

    // Stale unused clients make way; the one with a grant stays.
    const { client_id: fresh } = await register(project);
    const remaining = await db
      .select({ id: tenantMcpClients.id })
      .from(tenantMcpClients)
      .where(eq(tenantMcpClients.projectId, project.id));
    expect(remaining.map((row) => row.id).sort()).toEqual([used, fresh].sort());

    // Clients registered within the day are not dropped, so the cap still holds.
    await fill(new Date());
    const refused = await customerRequest(project, "/oauth/register", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ client_name: "Claude", redirect_uris: [REDIRECT] }),
    });
    expect(await refused.json()).toMatchObject({ error: "temporarily_unavailable" });
    await db.delete(tenantMcpClients).where(eq(tenantMcpClients.clientName, "flood"));
  });

  it("does not revive a grant's tokens when the provider changes and changes back", async () => {
    const project = acme.production;
    const { tokens, clientId } = await signIn(project, { sub: "auth0|eve" });
    const current = (await readEmbedOidcClient(project.id))!;
    const other = "https://login.other.example/";
    await saveEmbedOidcClient(
      project.id,
      { issuer: other, clientId: UPSTREAM_CLIENT, expectedRevision: current.revision },
      { ...provider, issuer: other },
      acme.ownerId,
    );
    expect((await mcpAuthorize(project, tokens.access_token)).ok).toBe(false);
    await saveEmbedOidcClient(
      project.id,
      { issuer: ISSUER, clientId: UPSTREAM_CLIENT, expectedRevision: current.revision + 1 },
      provider,
      acme.ownerId,
    );

    // The same user signs in again through the same client, reviving the grant.
    const again = await signIn(project, { sub: "auth0|eve" }, clientId);
    expect((await mcpAuthorize(project, again.tokens.access_token)).ok).toBe(true);
    expect((await mcpAuthorize(project, tokens.access_token)).ok).toBe(false);
    const stale = await refresh(project, clientId, tokens.refresh_token);
    expect(await stale.json()).toMatchObject({ error: "invalid_grant" });
  });
  it("ends every token of the old issuer's grants when the issuer changes, in one audit event", async () => {
    const project = acme.production;
    const fay = await signIn(project, { sub: "auth0|fay" });
    const gus = await signIn(project, { sub: "auth0|gus", org_id: "contoso" });
    const elsewhere = await signIn(globex.production, { sub: "auth0|fay" });
    const revocations = () =>
      db
        .select({
          id: auditEvents.id,
          projectId: auditEvents.projectId,
          targetId: auditEvents.targetId,
          metadata: auditEvents.metadata,
          actorUserId: auditEvents.actorUserId,
        })
        .from(auditEvents)
        .where(
          and(
            eq(auditEvents.action, "tenant_mcp.grant_revoked"),
            eq(auditEvents.projectId, project.id),
          ),
        );
    // Rows come back in no set order (no ORDER BY), so new ones are told apart by id.
    const before = new Set((await revocations()).map((row) => row.id));

    const current = (await readEmbedOidcClient(project.id))!;
    const other = "https://login.changed.example/";
    await saveEmbedOidcClient(
      project.id,
      { issuer: other, clientId: UPSTREAM_CLIENT, expectedRevision: current.revision },
      { ...provider, issuer: other },
      acme.ownerId,
    );

    // Both users' grants ended, with the provider's refresh tokens they held.
    const ended = await db
      .select({
        subject: tenantMcpGrants.subject,
        revokedAt: tenantMcpGrants.revokedAt,
        revokedReason: tenantMcpGrants.revokedReason,
        upstreamRefreshToken: tenantMcpGrants.upstreamRefreshToken,
      })
      .from(tenantMcpGrants)
      .where(eq(tenantMcpGrants.projectId, project.id));
    for (const subject of ["auth0|fay", "auth0|gus"]) {
      expect(ended.find((grant) => grant.subject === subject)).toMatchObject({
        revokedReason: "provider-changed",
        upstreamRefreshToken: null,
      });
    }
    expect(ended.every((grant) => grant.revokedAt !== null)).toBe(true);
    // And every token any of the project's grants issued.
    const liveTokens = await db
      .select({ id: tenantMcpTokens.id })
      .from(tenantMcpTokens)
      .innerJoin(tenantMcpGrants, eq(tenantMcpGrants.id, tenantMcpTokens.grantId))
      .where(and(eq(tenantMcpGrants.projectId, project.id), isNull(tenantMcpTokens.revokedAt)));
    expect(liveTokens).toEqual([]);
    for (const { tokens, clientId } of [fay, gus]) {
      expect((await mcpAuthorize(project, tokens.access_token)).ok).toBe(false);
      expect((await refresh(project, clientId, tokens.refresh_token)).status).toBe(400);
    }
    const after = await revocations();
    expect(
      after
        .filter((row) => !before.has(row.id))
        .map(({ projectId, targetId, metadata, actorUserId }) => ({
          projectId,
          targetId,
          metadata,
          actorUserId,
        })),
    ).toEqual([
      {
        projectId: project.id,
        targetId: null,
        metadata: { reason: "provider-changed" },
        actorUserId: acme.ownerId,
      },
    ]);
    // Another project's grant from the same issuer is untouched.
    expect((await mcpAuthorize(globex.production, elsewhere.tokens.access_token)).ok).toBe(true);

    // Changing back ends nothing more, so it records nothing.
    await saveEmbedOidcClient(
      project.id,
      { issuer: ISSUER, clientId: UPSTREAM_CLIENT, expectedRevision: current.revision + 1 },
      provider,
      acme.ownerId,
    );
    expect(await revocations()).toHaveLength(after.length);
  });
});

describe("managing tenant MCP access (real Postgres)", () => {
  it("lists grants by tenant and user, and revokes one or a tenant's on the next call", async () => {
    const ann = await signIn(acme.production, { sub: "auth0|ann-2" });
    const bob = await signIn(acme.production, { sub: "auth0|bob" });
    const carl = await signIn(acme.production, { sub: "auth0|carl", org_id: "contoso" });
    await mcpAuthorize(acme.production, ann.tokens.access_token);
    const listed = await listTenantMcpGrants(acme.production.id);
    const annGrant = listed.find((grant) => grant.subject === "auth0|ann-2")!;
    expect(annGrant).toMatchObject({
      tenantKey: "northwind",
      tenantName: "Northwind",
      subjectLabel: "ann@northwind.test",
      clientName: "Claude",
      permissionSet: "viewer",
    });
    expect(annGrant.lastUsedAt).not.toBeNull();

    expect(
      await revokeTenantMcpGrant(acme.production.id, annGrant.id, userActor(acme.ownerId)),
    ).toBe(true);
    expect((await mcpAuthorize(acme.production, ann.tokens.access_token)).ok).toBe(false);
    expect((await refresh(acme.production, ann.clientId, ann.tokens.refresh_token)).status).toBe(
      400,
    );
    expect((await mcpAuthorize(acme.production, bob.tokens.access_token)).ok).toBe(true);
    // Another project can't revoke it.
    const bobGrant = (await listTenantMcpGrants(acme.production.id)).find(
      (grant) => grant.subject === "auth0|bob",
    )!;
    expect(
      await revokeTenantMcpGrant(globex.production.id, bobGrant.id, userActor(globex.ownerId)),
    ).toBe(false);

    expect(
      await revokeTenantMcpGrantsForTenant(
        acme.production.id,
        "northwind",
        userActor(acme.ownerId),
      ),
    ).toBeGreaterThan(0);
    expect((await mcpAuthorize(acme.production, bob.tokens.access_token)).ok).toBe(false);
    expect((await mcpAuthorize(acme.production, carl.tokens.access_token)).ok).toBe(true);
    const revocations = await db
      .select({ metadata: auditEvents.metadata, actorUserId: auditEvents.actorUserId })
      .from(auditEvents)
      .where(eq(auditEvents.action, "tenant_mcp.grant_revoked"));
    expect(revocations).toEqual(
      expect.arrayContaining([
        { metadata: { reason: "admin" }, actorUserId: acme.ownerId },
        { metadata: { reason: "admin", tenantKey: "northwind" }, actorUserId: acme.ownerId },
      ]),
    );
  });

  it("ends a disabled tenant's grants for good, on the next call", async () => {
    const { tokens, clientId } = await signIn(acme.production, {
      sub: "auth0|dee",
      org_id: "contoso",
    });
    const [contoso] = (await listEmbedTenants(acme.production.id)).filter(
      (tenant) => tenant.tenantKey === "contoso",
    );
    await updateEmbedTenant(acme.production.id, contoso!.id, { enabled: false });
    expect(await mcpAuthorize(acme.production, tokens.access_token)).toMatchObject({
      ok: false,
      reason: "tenant-forbidden",
      // Only the owning project's Logs see the cause.
      refusal: { code: "HQ_CLOUD_ACCESS_TENANT_DISABLED" },
    });
    await updateEmbedTenant(acme.production.id, contoso!.id, { enabled: true });
    // Re-enabling the tenant doesn't bring the connection back.
    expect((await mcpAuthorize(acme.production, tokens.access_token)).ok).toBe(false);
    expect((await refresh(acme.production, clientId, tokens.refresh_token)).status).toBe(400);
    const [grant] = await db
      .select({ revokedReason: tenantMcpGrants.revokedReason })
      .from(tenantMcpGrants)
      .where(
        and(
          eq(tenantMcpGrants.projectId, acme.production.id),
          eq(tenantMcpGrants.subject, "auth0|dee"),
        ),
      );
    expect(grant?.revokedReason).toBe("tenant-disabled");
    // Signing in again works: the customer's provider vouches for them anew.
    const again = await signIn(acme.production, { sub: "auth0|dee", org_id: "contoso" });
    expect((await mcpAuthorize(acme.production, again.tokens.access_token)).ok).toBe(true);
  });

  it("ends every connection when sign-in is turned off", async () => {
    const { tokens, clientId } = await signIn(globex.production, { org_id: "northwind" });
    expect((await mcpAuthorize(globex.production, tokens.access_token)).ok).toBe(true);
    expect(await deleteEmbedOidcClient(globex.production.id, globex.ownerId)).toBe(true);
    expect((await mcpAuthorize(globex.production, tokens.access_token)).ok).toBe(false);
    expect((await refresh(globex.production, clientId, tokens.refresh_token)).status).toBe(404);
    expect(
      (await customerRequest(globex.production, "/.well-known/oauth-authorization-server")).status,
    ).toBe(404);
  });
});

/** The stored row of a refresh token a sign-in returned. */
async function refreshRow(refreshToken: string) {
  const [row] = await db
    .select({
      id: tenantMcpTokens.id,
      grantId: tenantMcpTokens.grantId,
      familyId: tenantMcpTokens.familyId,
    })
    .from(tenantMcpTokens)
    .where(eq(tenantMcpTokens.hashedToken, hashTenantMcpSecret("refresh", refreshToken)));
  return row!;
}

/**
 * Runs `work` while another connection holds what `lock` takes, and lets it
 * go once `work` is waiting on it, so the two interleave the way a race would.
 */
async function whileLocked<T>(
  lock: (client: Client) => Promise<unknown>,
  work: () => Promise<T>,
): Promise<T> {
  const blocker = new Client({ connectionString: process.env.ISOLATION_DATABASE_URL });
  await blocker.connect();
  await blocker.query("BEGIN");
  const pid = (await blocker.query("SELECT pg_backend_pid() AS pid")).rows[0].pid as number;
  await lock(blocker);
  const pending = work();
  try {
    let blocked = false;
    for (let attempt = 0; attempt < 200 && !blocked; attempt++) {
      const waiting = await blocker.query(
        "SELECT 1 FROM pg_stat_activity WHERE $1 = ANY(pg_blocking_pids(pid))",
        [pid],
      );
      blocked = waiting.rows.length > 0;
      if (!blocked) await new Promise((resolve) => setTimeout(resolve, 10));
    }
    expect(blocked).toBe(true);
    await blocker.query("COMMIT");
    return await pending;
  } finally {
    await blocker.query("ROLLBACK");
    await blocker.end();
    await pending.catch(() => undefined);
  }
}

describe("tenant MCP revocation races (real Postgres)", () => {
  it("issues nothing into a family revoked while a refresh was issuing", async () => {
    const { tokens } = await signIn(acme.production, { sub: "auth0|race-1" });
    const parent = await refreshRow(tokens.refresh_token);
    // The family is revoked first; the refresh's issue waits on it, then re-reads it.
    const issued = await whileLocked(
      (client) =>
        client.query("UPDATE tenant_mcp_token SET revoked_at = now() WHERE family_id = $1", [
          parent.familyId,
        ]),
      () => issueTenantMcpTokens(parent.grantId, { familyId: parent.familyId, tokenId: parent.id }),
    );
    expect(issued).toBeNull();
    const live = await db
      .select({ id: tenantMcpTokens.id })
      .from(tenantMcpTokens)
      .where(and(eq(tenantMcpTokens.familyId, parent.familyId), isNull(tenantMcpTokens.revokedAt)));
    expect(live).toEqual([]);
  });

  it("sweeps what a refresh issued while the family was being revoked", async () => {
    const { tokens } = await signIn(acme.production, { sub: "auth0|race-2" });
    const parent = await refreshRow(tokens.refresh_token);
    const lateId = crypto.randomUUID();
    // The refresh issues first (holding its parent for share); the revocation waits for it.
    await whileLocked(
      async (client) => {
        await client.query("SELECT id FROM tenant_mcp_token WHERE id = $1 FOR SHARE", [parent.id]);
        await client.query(
          `INSERT INTO tenant_mcp_token (id, grant_id, family_id, kind, hashed_token, expires_at)
           VALUES ($1, $2, $3, 'access', $4, now() + interval '10 minutes')`,
          [lateId, parent.grantId, parent.familyId, `late-${lateId}`],
        );
      },
      () => revokeTenantMcpTokenFamily(parent.familyId),
    );
    const [late] = await db
      .select({ revokedAt: tenantMcpTokens.revokedAt })
      .from(tenantMcpTokens)
      .where(eq(tenantMcpTokens.id, lateId));
    expect(late?.revokedAt).not.toBeNull();
  });

  it("issues nothing for a revoked grant, and a revived grant brings back none of its tokens", async () => {
    const { tokens, clientId } = await signIn(acme.production, { sub: "auth0|race-3" });
    const parent = await refreshRow(tokens.refresh_token);
    await revokeTenantMcpGrant(acme.production.id, parent.grantId, userActor(acme.ownerId));
    expect(await issueTenantMcpTokens(parent.grantId)).toBeNull();

    // A token an older revocation missed, still live on the revoked grant.
    await db
      .update(tenantMcpTokens)
      .set({ revokedAt: null })
      .where(eq(tenantMcpTokens.hashedToken, hashTenantMcpSecret("access", tokens.access_token)));
    const again = await signIn(acme.production, { sub: "auth0|race-3" }, clientId);
    expect((await mcpAuthorize(acme.production, again.tokens.access_token)).ok).toBe(true);
    expect((await mcpAuthorize(acme.production, tokens.access_token)).ok).toBe(false);
  });

  it("ends the MCP sign-ins of a tenant a sync disables", async () => {
    const { tokens } = await signIn(acme.production, { sub: "auth0|sync", org_id: "synced" });
    expect((await mcpAuthorize(acme.production, tokens.access_token)).ok).toBe(true);

    await syncTenants(
      acme.production.id,
      [{ id: "synced", name: "Synced", enabled: false }],
      apiKeyActor("sync-key"),
    );
    const [grant] = await db
      .select({ revokedReason: tenantMcpGrants.revokedReason })
      .from(tenantMcpGrants)
      .where(eq(tenantMcpGrants.subject, "auth0|sync"));
    expect(grant?.revokedReason).toBe("tenant-disabled");

    // Enabled again by the next sync, the connection still stays ended.
    await syncTenants(
      acme.production.id,
      [{ id: "synced", name: "Synced", enabled: true }],
      apiKeyActor("sync-key"),
    );
    expect((await mcpAuthorize(acme.production, tokens.access_token)).ok).toBe(false);
  });
});

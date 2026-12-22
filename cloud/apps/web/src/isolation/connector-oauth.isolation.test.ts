import { createHash, randomBytes } from "node:crypto";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { auth } from "@/auth";
import { GET as authGet, POST as authPost } from "@/app/api/auth/[...all]/route";
import { POST as approve } from "@/app/api/oauth/connector/route";
import { GET as metadata } from "@/app/.well-known/oauth-protected-resource/mcp/route";
import { db } from "@/db";
import * as schema from "@/db/schema";
import { handleConnectorRequest } from "@/lib/connector/route";
import { revokeConnectorGrant } from "@/lib/connector/oauth";
import { addMember, purgeIsolationRows, seedOrganisation } from "./fixtures";

/**
 * A member connects an MCP client to the hypequery connector with
 * OAuth, and the grant stays bound to their live membership. Real Postgres and
 * the real Better Auth provider; the member signs in with a throwaway
 * email-and-password instance over the same tables.
 */

const origin = "http://localhost:3000";
const resource = `${origin}/mcp`;
/** The app's own origin, as `mcp.hypequery.com` is in production. */
const appOrigin = "http://mcp.localhost:3000";
const appResource = `${appOrigin}/mcp`;
const redirectUri = "http://127.0.0.1:49233/callback";
const login = betterAuth({
  baseURL: origin,
  secret: "isolation-suite-secret-not-for-production",
  database: drizzleAdapter(db, { provider: "pg", schema }),
  emailAndPassword: { enabled: true },
});

let organization: Awaited<ReturnType<typeof seedOrganisation>>;
let cookie: string;
let userId: string;
const clientIds: string[] = [];

beforeAll(async () => {
  await purgeIsolationRows();
  organization = await seedOrganisation("connector");
  const signUp = await login.handler(
    new Request(`${origin}/api/auth/sign-up/email`, {
      method: "POST",
      headers: { "content-type": "application/json", origin },
      body: JSON.stringify({
        name: "Connector member",
        email: `iso-connector-${crypto.randomUUID()}@example.test`,
        password: "probe-password-123456",
      }),
    }),
  );
  expect(signUp.status).toBe(200);
  userId = ((await signUp.json()) as { user: { id: string } }).user.id;
  cookie = signUp.headers.get("set-cookie")!.split(";")[0]!;
  // A Developer, not an Admin: any member may connect (0019 §3).
  await addMember(organization.organizationId, userId, "member");
  const active = await auth.handler(
    new Request(`${origin}/api/auth/organization/set-active`, {
      method: "POST",
      headers: { cookie, origin, "content-type": "application/json" },
      body: JSON.stringify({ organizationId: organization.organizationId }),
    }),
  );
  expect(active.status, await active.clone().text()).toBe(200);
  await authGet(new Request(`${origin}/api/auth/.well-known/oauth-authorization-server`));
});

afterAll(async () => {
  for (const clientId of clientIds) {
    await db.delete(schema.mcpOAuthClient).where(eq(schema.mcpOAuthClient.clientId, clientId));
  }
  await purgeIsolationRows();
});

async function connect(scope: string, resource = `${origin}/mcp`) {
  const registration = await authPost(
    new Request(`${origin}/api/auth/oauth2/register`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        client_name: "Connector isolation client",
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
    state: "connector-test",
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
  return {
    clientId,
    accessToken: ((await token.json()) as { access_token: string }).access_token,
  };
}

function rpc(
  accessToken: string,
  id: number,
  method: string,
  params: unknown = {},
  url = resource,
) {
  return handleConnectorRequest(
    new Request(url, {
      method: "POST",
      headers: {
        authorization: `Bearer ${accessToken}`,
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "mcp-protocol-version": "2025-06-18",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
    }),
  );
}

async function toolNames(accessToken: string) {
  const response = await rpc(accessToken, 1, "tools/list");
  expect(response.status).toBe(200);
  return ((await response.json()) as { result: { tools: { name: string }[] } }).result.tools.map(
    (tool) => tool.name,
  );
}

describe("hypequery connector OAuth (real Postgres)", () => {
  it("publishes resource metadata naming the connector scopes", async () => {
    const body = (await metadata(
      new Request(`${origin}/.well-known/oauth-protected-resource/mcp`),
    ).json()) as { resource: string; scopes_supported: string[] };
    expect(body.resource).toBe(resource);
    expect(body.scopes_supported).toEqual(
      expect.arrayContaining(["data:read", "manage:read", "manage:write"]),
    );
  });

  it("advertises PKCE, client metadata documents and its documentation", async () => {
    const response = await authGet(
      new Request(`${origin}/api/auth/.well-known/oauth-authorization-server`),
    );
    const body = (await response.json()) as Record<string, unknown>;
    expect(body).toMatchObject({
      issuer: `${origin}/api/auth`,
      code_challenge_methods_supported: ["S256"],
      client_id_metadata_document_supported: true,
      service_documentation: "https://hypequery.com/docs",
    });
    expect(body.token_endpoint_auth_methods_supported).toEqual(expect.arrayContaining(["none"]));
    // Not linked until the privacy policy and terms are published.
    expect(body).not.toHaveProperty("op_policy_uri");
  });

  it("lets a Developer connect with the scopes they approved, acting as themselves", async () => {
    const { accessToken } = await connect("data:read offline_access");
    expect(await toolNames(accessToken)).toEqual([
      "projects_list",
      "projects_get",
      "projects_connect_info",
      // Offered under every scope.
      "hypequery_feedback",
      "list_datasets",
      "get_dataset_schema",
      "query_dataset",
      // #578: a member's /mcp serves a release's business context, as Core does.
      "get_business_context",
    ]);

    const listed = await rpc(accessToken, 2, "tools/call", {
      name: "projects_list",
      arguments: {},
    });
    const projects = (
      (await listed.json()) as {
        result: { structuredContent: { projects: { slug: string }[] } };
      }
    ).result.structuredContent.projects.map((project) => project.slug);
    // Every project is its own target, including the two split from one.
    expect(projects.sort()).toEqual(["analytics", "analytics-staging", "billing"]);

    // A slug the member's organisation has no project for is refused, not guessed.
    const unknown = await rpc(accessToken, 3, "tools/call", {
      name: "list_datasets",
      arguments: { project: "analytics-elsewhere" },
    });
    expect(
      ((await unknown.json()) as { result: { structuredContent: unknown } }).result
        .structuredContent,
    ).toMatchObject({ error: { code: "PROJECT_NOT_FOUND" } });
  });

  it("refuses the token once the grant is revoked", async () => {
    const { accessToken, clientId } = await connect("data:read");
    expect((await rpc(accessToken, 1, "tools/list")).status).toBe(200);

    await revokeConnectorGrant(userId, clientId);
    const refused = await rpc(accessToken, 2, "tools/list");
    expect(refused.status).toBe(401);
    expect(refused.headers.get("www-authenticate")).toContain("invalid_token");
  });

  it("serves the app origin when configured, each token only on the origin it was issued for", async () => {
    vi.stubEnv("HYPEQUERY_APP_MCP_ORIGIN", appOrigin);
    try {
      const described = (await metadata(
        new Request(`${appOrigin}/.well-known/oauth-protected-resource/mcp`),
      ).json()) as { resource: string; authorization_servers: string[] };
      expect(described.resource).toBe(appResource);
      expect(described.authorization_servers).toEqual([`${origin}/api/auth`]);

      const onApp = await connect("data:read", appResource);
      expect((await rpc(onApp.accessToken, 1, "tools/list", {}, appResource)).status).toBe(200);
      // The same token, on the app origin's /mcp: issued for the other resource.
      const elsewhere = await rpc(onApp.accessToken, 2, "tools/list", {}, resource);
      expect(elsewhere.status).toBe(401);
      expect(elsewhere.headers.get("www-authenticate")).toContain(
        `resource_metadata="${origin}/.well-known/oauth-protected-resource/mcp"`,
      );

      // Connections made on the app origin keep working there, and only there.
      const onCloud = await connect("data:read");
      expect((await rpc(onCloud.accessToken, 3, "tools/list")).status).toBe(200);
      const onAppHost = await rpc(onCloud.accessToken, 4, "tools/list", {}, appResource);
      expect(onAppHost.status).toBe(401);
      expect(onAppHost.headers.get("www-authenticate")).toContain(
        `resource_metadata="${appOrigin}/.well-known/oauth-protected-resource/mcp"`,
      );

      // Any other origin is neither: refused as a resource to authorize for.
      const elsewhereAuthorize = await authGet(
        new Request(
          `${origin}/api/auth/oauth2/authorize?resource=${encodeURIComponent(
            "http://other.localhost:3000/mcp",
          )}`,
          { headers: { cookie } },
        ),
      );
      expect(elsewhereAuthorize.status).toBe(400);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("refuses the token once the member leaves the organisation", async () => {
    const { accessToken } = await connect("data:read manage:read");
    expect((await rpc(accessToken, 1, "tools/list")).status).toBe(200);

    await db
      .delete(schema.member)
      .where(
        and(
          eq(schema.member.organizationId, organization.organizationId),
          eq(schema.member.userId, userId),
        ),
      );
    expect((await rpc(accessToken, 2, "tools/list")).status).toBe(401);
  });
});

import { createHash, randomBytes } from "node:crypto";
import { discoverAuthorizationServerMetadata } from "@modelcontextprotocol/sdk/client/auth.js";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { auth } from "@/auth";
import { GET as discoverMetadata } from "@/app/.well-known/oauth-authorization-server/api/auth/route";
import { GET as authorize, POST as authPost } from "@/app/api/auth/[...all]/route";
import { POST as approve } from "@/app/api/oauth/authorize/route";
import { db } from "@/db";
import * as schema from "@/db/schema";
import { createEmbedTenant } from "@/lib/embed-access/store";
import { authorizeMcpRequest } from "@/lib/mcp/authorization";
import { customerEndpointOrigin } from "@/lib/endpoints/customer-host";
import { revokeMcpOAuthGrant } from "@/lib/mcp-oauth/provider-grants";
import { MCP_RESOURCE_CLIENT_ID, mcpResourceClientSecret } from "@/lib/mcp-oauth/provider-resource";
import { addMember, purgeIsolationRows, seedOrganisation } from "./fixtures";

// The draft is made up: what is under test is the resource its tokens are bound to.
const draft = vi.hoisted(() => ({
  id: "0b6f4a52-6f0e-4d0a-9c4e-3a1d5e7f9b21",
  target: undefined as { project: string; environment: string } | undefined,
}));
vi.mock("@/lib/control-plane/drafts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/control-plane/drafts")>()),
  readDraftDeploymentContract: async (project: string, draftId: string) =>
    draftId === draft.id && project === draft.target?.project
      ? { draftId, target: draft.target }
      : undefined,
}));

const origin = "http://localhost:3000";
const redirectUri = "http://127.0.0.1:49231/callback";
const login = betterAuth({
  baseURL: origin,
  secret: "isolation-suite-secret-not-for-production",
  database: drizzleAdapter(db, { provider: "pg", schema }),
  emailAndPassword: { enabled: true },
});

describe("Better Auth MCP OAuth in the app", () => {
  let organization: Awaited<ReturnType<typeof seedOrganisation>>;
  let cookie: string;
  let clientId: string;
  let userId: string;
  let customerResource: string;
  let stagingCustomerResource: string;
  let draftResource: string;

  beforeAll(async () => {
    await purgeIsolationRows();
    organization = await seedOrganisation("better-auth-mcp");
    draft.target = organization.production.target;
    draftResource = `${origin}/api/gateway/${organization.production.protocolName}/draft/${draft.id}/mcp`;
    // Consent grants only customers from the registry.
    await createEmbedTenant(organization.production.id, {
      tenantKey: "customer-42",
      displayName: "Customer 42",
      enabled: true,
    });
    customerResource = `${customerEndpointOrigin(organization.production.endpointSlug)}/mcp`;
    stagingCustomerResource = `${customerEndpointOrigin(organization.staging.endpointSlug)}/mcp`;
    const signUp = await login.handler(
      new Request(`${origin}/api/auth/sign-up/email`, {
        method: "POST",
        headers: { "content-type": "application/json", origin },
        body: JSON.stringify({
          name: "OAuth approver",
          email: `iso-oauth-${crypto.randomUUID()}@example.test`,
          password: "probe-password-123456",
        }),
      }),
    );
    expect(signUp.status).toBe(200);
    userId = ((await signUp.json()) as { user: { id: string } }).user.id;
    cookie = signUp.headers.get("set-cookie")!.split(";")[0]!;
    await addMember(organization.organizationId, userId, "admin");
    const metadata = await authorize(
      new Request(`${origin}/api/auth/.well-known/oauth-authorization-server`),
    );
    expect(metadata.status).toBe(200);
    expect(await metadata.json()).toMatchObject({
      issuer: `${origin}/api/auth`,
      client_id_metadata_document_supported: true,
      registration_endpoint: `${origin}/api/auth/oauth2/register`,
    });
    const discovered = await discoverAuthorizationServerMetadata(`${origin}/api/auth`, {
      fetchFn: async (input) => {
        expect(new URL(String(input)).pathname).toBe(
          "/.well-known/oauth-authorization-server/api/auth",
        );
        return discoverMetadata(new Request(String(input)));
      },
    });
    expect(discovered).toMatchObject({
      issuer: `${origin}/api/auth`,
      authorization_endpoint: `${origin}/api/auth/oauth2/authorize`,
      token_endpoint: `${origin}/api/auth/oauth2/token`,
    });
    const resource = `${origin}/api/gateway/${organization.production.protocolName}/mcp`;
    const registration = await authPost(
      new Request(`${origin}/api/auth/oauth2/register`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          client_name: "Isolation client",
          redirect_uris: [redirectUri],
          token_endpoint_auth_method: "none",
          grant_types: ["authorization_code", "refresh_token"],
          response_types: ["code"],
          resources: [resource, customerResource, draftResource],
        }),
      }),
    );
    expect(registration.status, await registration.clone().text()).toBe(201);
    const client = (await registration.json()) as { client_id: string };
    clientId = client.client_id;
  });

  afterAll(async () => {
    if (clientId)
      await db
        .delete(schema.mcpOAuthClient)
        .where((await import("drizzle-orm")).eq(schema.mcpOAuthClient.clientId, clientId));
    await purgeIsolationRows();
  });

  it.each(["legacy", "customer", "draft"])(
    "issues, refreshes and revokes a grant for the %s resource",
    async (address) => {
      const target = organization.production.target;
      const legacyResource = `${origin}/api/gateway/${organization.production.protocolName}/mcp`;
      const resource =
        address === "customer"
          ? customerResource
          : address === "draft"
            ? draftResource
            : legacyResource;
      const otherResource = address === "customer" ? legacyResource : customerResource;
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
        state: "cloud-test",
      }))
        url.searchParams.set(key, value);
      const start = await authorize(new Request(url, { headers: { cookie } }));
      expect(start.status).toBe(302);
      const consentLocation = start.headers.get("location")!;
      expect(consentLocation).toMatch(/^\/oauth\/authorize\?/);
      const pageParams: Record<string, string | string[]> = {};
      for (const [key, value] of new URL(consentLocation, origin).searchParams) {
        const previous = pageParams[key];
        pageParams[key] =
          previous === undefined
            ? value
            : Array.isArray(previous)
              ? [...previous, value]
              : [previous, value];
      }
      const reconstructed = new URLSearchParams();
      for (const [key, values] of Object.entries(pageParams)) {
        if (typeof values === "string") reconstructed.append(key, values);
        else for (const value of values) reconstructed.append(key, value);
      }
      const approvalRequest = () =>
        new Request(`${origin}/api/oauth/authorize`, {
          method: "POST",
          headers: { cookie, origin, "content-type": "application/json" },
          body: JSON.stringify({
            oauthQuery: reconstructed.toString(),
            accept: true,
            roles: ["analyst"],
            scopes: ["orders:read"],
            tenants: ["customer-42"],
          }),
        });
      // Only Admins approve: a grant carries the roles, scopes and tenants its
      // approver chose (decision 0014 §4).
      for (const role of ["guest", "analyst", "member"]) {
        await db
          .update(schema.member)
          .set({ role })
          .where(
            and(
              eq(schema.member.userId, userId),
              eq(schema.member.organizationId, organization.organizationId),
            ),
          );
        expect((await approve(approvalRequest())).status, role).toBe(403);
      }
      await db
        .update(schema.member)
        .set({ role: "admin" })
        .where(
          and(
            eq(schema.member.userId, userId),
            eq(schema.member.organizationId, organization.organizationId),
          ),
        );
      const approved = await approve(approvalRequest());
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
      const issued = (await token.json()) as { access_token: string; refresh_token: string };
      expect(issued.access_token).toMatch(/^hqmcp_/);
      const mcpRequest = (accessToken: string, tenant = "customer-42") =>
        new Request(resource, {
          method: "POST",
          headers: { authorization: `Bearer ${accessToken}`, "x-hypequery-tenant-id": tenant },
        });
      const accepted = await authorizeMcpRequest(mcpRequest(issued.access_token), target);
      expect(accepted).toMatchObject({
        ok: true,
        context: {
          projectId: organization.production.id,
          principal: { roles: ["analyst"], scopes: ["mcp:invoke", "orders:read"] },
          tenantId: "customer-42",
          // The approver's per-user MCP limits apply to the grant's calls.
          user: { userId },
        },
      });
      expect((await authorizeMcpRequest(mcpRequest(issued.access_token, "wrong"), target)).ok).toBe(
        false,
      );
      expect(
        (await authorizeMcpRequest(mcpRequest(issued.access_token), organization.staging.target))
          .ok,
      ).toBe(false);
      expect(
        (
          await authorizeMcpRequest(
            new Request(otherResource, {
              headers: { authorization: `Bearer ${issued.access_token}` },
            }),
            target,
          )
        ).ok,
      ).toBe(false);
      expect(
        (
          await authorizeMcpRequest(
            new Request(stagingCustomerResource, {
              headers: { authorization: `Bearer ${issued.access_token}` },
            }),
            organization.staging.target,
          )
        ).ok,
      ).toBe(false);
      const wrongRefresh = await auth.handler(
        new Request(`${origin}/api/auth/oauth2/token`, {
          method: "POST",
          headers: { "content-type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({
            grant_type: "refresh_token",
            client_id: clientId,
            refresh_token: issued.refresh_token,
            resource: `${origin}/api/gateway/${organization.staging.protocolName}/mcp`,
          }),
        }),
      );
      expect(wrongRefresh.status).toBe(400);
      expect(((await wrongRefresh.json()) as { error: string }).error).toBe("invalid_target");
      const refresh = await auth.handler(
        new Request(`${origin}/api/auth/oauth2/token`, {
          method: "POST",
          headers: { "content-type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({
            grant_type: "refresh_token",
            client_id: clientId,
            refresh_token: issued.refresh_token,
            resource,
          }),
        }),
      );
      expect(refresh.status, await refresh.clone().text()).toBe(200);
      const renewed = (await refresh.json()) as { access_token: string };
      expect((await authorizeMcpRequest(mcpRequest(renewed.access_token), target)).ok).toBe(true);
      await db
        .delete(schema.member)
        .where(
          and(
            eq(schema.member.userId, userId),
            eq(schema.member.organizationId, organization.organizationId),
          ),
        );
      expect((await authorizeMcpRequest(mcpRequest(renewed.access_token), target)).ok).toBe(false);
      await addMember(organization.organizationId, userId, "admin");
      expect((await authorizeMcpRequest(mcpRequest(renewed.access_token), target)).ok).toBe(true);
      // Demoting the approver ends their clients' access on the next call.
      const setRole = (role: string) =>
        db
          .update(schema.member)
          .set({ role })
          .where(
            and(
              eq(schema.member.userId, userId),
              eq(schema.member.organizationId, organization.organizationId),
            ),
          );
      await setRole("member");
      expect((await authorizeMcpRequest(mcpRequest(renewed.access_token), target)).ok).toBe(false);
      await setRole("admin");
      expect((await authorizeMcpRequest(mcpRequest(renewed.access_token), target)).ok).toBe(true);
      if (!accepted.ok || accepted.context.actor.kind !== "credential")
        throw new Error("missing grant");
      expect(
        await revokeMcpOAuthGrant(organization.production.id, accepted.context.actor.credentialId),
      ).toBe(true);
      expect((await authorizeMcpRequest(mcpRequest(issued.access_token), target)).ok).toBe(false);
      expect((await authorizeMcpRequest(mcpRequest(renewed.access_token), target)).ok).toBe(false);
      const introspection = await auth.handler(
        new Request(`${origin}/api/auth/oauth2/introspect`, {
          method: "POST",
          headers: { "content-type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({
            token: issued.access_token,
            client_id: MCP_RESOURCE_CLIENT_ID,
            client_secret: mcpResourceClientSecret(),
          }),
        }),
      );
      expect(((await introspection.json()) as { active: boolean }).active).toBe(false);
      const revokedRefresh = await auth.handler(
        new Request(`${origin}/api/auth/oauth2/token`, {
          method: "POST",
          headers: { "content-type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({
            grant_type: "refresh_token",
            client_id: clientId,
            refresh_token: issued.refresh_token,
            resource,
          }),
        }),
      );
      expect(revokedRefresh.status).toBe(400);
      const reconnect = await authorize(new Request(url, { headers: { cookie } }));
      expect(reconnect.status).toBe(302);
      expect(reconnect.headers.get("location")).toMatch(/^\/oauth\/authorize\?/);
    },
  );

  it("rejects registration and authorization for an unknown customer endpoint", async () => {
    const resource = "https://unknown-oauth-endpoint.hypequery.app/mcp";
    const registration = await authPost(
      new Request(`${origin}/api/auth/oauth2/register`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ redirect_uris: [redirectUri], resources: [resource] }),
      }),
    );
    expect(registration.status).toBe(400);
    expect(await registration.json()).toMatchObject({ error: "invalid_target" });
    const url = new URL(`${origin}/api/auth/oauth2/authorize`);
    url.searchParams.set("client_id", clientId);
    url.searchParams.set("resource", resource);
    const authorization = await authorize(new Request(url, { headers: { cookie } }));
    expect(authorization.status).toBe(400);
    expect(await authorization.json()).toMatchObject({ error: "invalid_target" });
  });
});

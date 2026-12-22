import { createHash, randomBytes } from "node:crypto";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { auth } from "@/auth";
import { GET as authGet, POST as authPost } from "@/app/api/auth/[...all]/route";
import { POST as approve } from "@/app/api/oauth/connector/route";
import { db } from "@/db";
import * as schema from "@/db/schema";
import { revokeConnectorGrant } from "@/lib/connector/oauth";
import { handleConnectorRequest } from "@/lib/connector/route";
import { addMember, purgeIsolationRows, seedOrganisation } from "./fixtures";

/**
 * A connector connection lasts until it is revoked, not until the browser
 * session that approved it ends. Real Postgres and the real Better Auth
 * provider, through the app's own token route.
 *
 * A client holds an access token (1 hour) and a rotating refresh token (30
 * days, `offline_access`). Both carry the id of the web session that approved
 * them, and Better Auth reports an access token inactive when that session is
 * past its expiry. The token route releases a client's refresh tokens from an
 * expired session before a refresh (`mcp-oauth/offline-access.ts`), so the
 * refresh a client makes on that refusal reconnects it.
 */

const origin = "http://localhost:3000";
const resource = `${origin}/mcp`;
const redirectUri = "http://127.0.0.1:49234/callback";
const login = betterAuth({
  baseURL: origin,
  secret: "isolation-suite-secret-not-for-production",
  database: drizzleAdapter(db, { provider: "pg", schema }),
  emailAndPassword: { enabled: true },
});

let organization: Awaited<ReturnType<typeof seedOrganisation>>;
let cookie: string;
let userId: string;
const email = `iso-connector-session-${crypto.randomUUID()}@example.test`;
const password = "probe-password-123456";
const clientIds: string[] = [];

/** A fresh web session for the member, as signing in again in a browser gives. */
async function signIn() {
  const signedIn = await login.handler(
    new Request(`${origin}/api/auth/sign-in/email`, {
      method: "POST",
      headers: { "content-type": "application/json", origin },
      body: JSON.stringify({ email, password }),
    }),
  );
  expect(signedIn.status, await signedIn.clone().text()).toBe(200);
  cookie = signedIn.headers.get("set-cookie")!.split(";")[0]!;
  const active = await auth.handler(
    new Request(`${origin}/api/auth/organization/set-active`, {
      method: "POST",
      headers: { cookie, origin, "content-type": "application/json" },
      body: JSON.stringify({ organizationId: organization.organizationId }),
    }),
  );
  expect(active.status, await active.clone().text()).toBe(200);
}

beforeAll(async () => {
  await purgeIsolationRows();
  organization = await seedOrganisation("connector-session");
  const signUp = await login.handler(
    new Request(`${origin}/api/auth/sign-up/email`, {
      method: "POST",
      headers: { "content-type": "application/json", origin },
      body: JSON.stringify({
        name: "Connector member",
        email,
        password,
      }),
    }),
  );
  expect(signUp.status).toBe(200);
  userId = ((await signUp.json()) as { user: { id: string } }).user.id;
  cookie = signUp.headers.get("set-cookie")!.split(";")[0]!;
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

type Tokens = { access_token: string; refresh_token?: string; expires_in?: number };

/** Through the app's route, as a client's request arrives: not Better Auth's handler alone. */
async function tokenRequest(body: Record<string, string>) {
  const response = await authPost(
    new Request(`${origin}/api/auth/oauth2/token`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(body),
    }),
  );
  return { status: response.status, body: (await response.json()) as Tokens };
}

async function connect() {
  const registration = await authPost(
    new Request(`${origin}/api/auth/oauth2/register`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        client_name: "Connector session client",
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
    scope: "data:read offline_access",
    state: "connector-session",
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
  const issued = await tokenRequest({
    grant_type: "authorization_code",
    client_id: clientId,
    redirect_uri: redirectUri,
    code,
    code_verifier: verifier,
    resource,
  });
  expect(issued.status).toBe(200);
  expect(issued.body.refresh_token).toBeTruthy();
  return { clientId, tokens: issued.body };
}

/** The status of one MCP call with this access token: 200 connected, 401 refused. */
async function mcpStatus(accessToken: string) {
  const response = await handleConnectorRequest(
    new Request(resource, {
      method: "POST",
      headers: {
        authorization: `Bearer ${accessToken}`,
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "mcp-protocol-version": "2025-06-18",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
    }),
  );
  return response.status;
}

const refresh = (clientId: string, refreshToken: string) =>
  tokenRequest({
    grant_type: "refresh_token",
    client_id: clientId,
    refresh_token: refreshToken,
    resource,
  });

async function webSessions() {
  return db
    .select({ id: schema.session.id, expiresAt: schema.session.expiresAt })
    .from(schema.session)
    .where(eq(schema.session.userId, userId));
}

async function refreshTokenSessions(clientId: string) {
  const rows = await db
    .select({ sessionId: schema.oauthRefreshToken.sessionId })
    .from(schema.oauthRefreshToken)
    .where(eq(schema.oauthRefreshToken.clientId, clientId));
  return rows.map((row) => row.sessionId);
}

async function expireWebSession() {
  const sessions = await webSessions();
  expect(sessions).toHaveLength(1);
  const { id } = sessions[0]!;
  // The session reaches its expiry: 7 days after its last use in a browser.
  await db
    .update(schema.session)
    .set({ expiresAt: new Date(Date.now() - 60_000) })
    .where(eq(schema.session.id, id));
  return id;
}

describe("a connector connection and the web session that approved it", () => {
  // Each case ends or expires the member's session, so each starts with one
  // fresh session and no others.
  beforeEach(async () => {
    await db.delete(schema.session).where(eq(schema.session.userId, userId));
    await signIn();
  });

  it("issues a 1-hour access token and keeps working across a refresh", async () => {
    const { clientId, tokens } = await connect();
    expect(tokens.expires_in).toBe(3600);
    expect(await mcpStatus(tokens.access_token)).toBe(200);

    const renewed = await refresh(clientId, tokens.refresh_token!);
    expect(renewed.status).toBe(200);
    expect(await mcpStatus(renewed.body.access_token)).toBe(200);
    // Rotation: the refresh token just used is spent.
    expect(renewed.body.refresh_token).not.toBe(tokens.refresh_token);
    expect((await refresh(clientId, tokens.refresh_token!)).status).toBe(400);
  });

  it("stays tied to a live web session, so nothing is released early", async () => {
    const { clientId, tokens } = await connect();
    const [{ id }] = (await webSessions()) as [{ id: string }, ...unknown[]];
    const renewed = await refresh(clientId, tokens.refresh_token!);
    expect(renewed.status).toBe(200);
    // Both the spent token and its replacement still name the session.
    expect(await refreshTokenSessions(clientId)).toEqual([id, id]);
  });

  it("reconnects on its next refresh after the web session expires", async () => {
    const { clientId, tokens } = await connect();
    expect(await mcpStatus(tokens.access_token)).toBe(200);
    await expireWebSession();

    // The access token in hand names the expired session and is refused...
    expect(await mcpStatus(tokens.access_token)).toBe(401);
    // ...the client refreshes, as it does on a 401, and is connected again.
    const renewed = await refresh(clientId, tokens.refresh_token!);
    expect(renewed.status).toBe(200);
    expect(await mcpStatus(renewed.body.access_token)).toBe(200);
    expect(await refreshTokenSessions(clientId)).toEqual([null, null]);

    // And it keeps renewing with the session still expired.
    const again = await refresh(clientId, renewed.body.refresh_token!);
    expect(again.status).toBe(200);
    expect(await mcpStatus(again.body.access_token)).toBe(200);
  });

  it("releases only the refreshing client's tokens", async () => {
    const first = await connect();
    const second = await connect();
    const id = await expireWebSession();

    expect((await refresh(first.clientId, first.tokens.refresh_token!)).status).toBe(200);
    expect(await refreshTokenSessions(first.clientId)).toEqual([null, null]);
    // The other client hasn't refreshed: its token still names the session.
    expect(await refreshTokenSessions(second.clientId)).toEqual([id]);
  });

  it("is still refused once the grant is revoked, session or no session", async () => {
    const { clientId, tokens } = await connect();
    await expireWebSession();
    const renewed = await refresh(clientId, tokens.refresh_token!);
    expect(await mcpStatus(renewed.body.access_token)).toBe(200);

    await revokeConnectorGrant(userId, clientId);
    expect(await mcpStatus(renewed.body.access_token)).toBe(401);
    // A refresh can't bring it back: the new token meets the same revoked grant.
    const afterRevoke = await refresh(clientId, renewed.body.refresh_token!);
    if (afterRevoke.status === 200) {
      expect(await mcpStatus(afterRevoke.body.access_token)).toBe(401);
    }
  });

  it("survives a sign-out of the web app after one refresh", async () => {
    const { clientId, tokens } = await connect();
    expect(await mcpStatus(tokens.access_token)).toBe(200);

    const signOut = await auth.handler(
      new Request(`${origin}/api/auth/sign-out`, {
        method: "POST",
        headers: { cookie, origin, "content-type": "application/json" },
        body: "{}",
      }),
    );
    expect(signOut.status, await signOut.clone().text()).toBe(200);

    // The access token in hand is refused, the refresh succeeds, and the new
    // token works: it no longer names a session.
    expect(await mcpStatus(tokens.access_token)).toBe(401);
    const renewed = await refresh(clientId, tokens.refresh_token!);
    expect(renewed.status).toBe(200);
    expect(await mcpStatus(renewed.body.access_token)).toBe(200);
  });
});

import { symmetricEncrypt } from "better-auth/crypto";
import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { auth } from "@/auth";
import { db } from "@/db";
import { mcpOAuthClient } from "@/db/schema";
import { authenticateConnectorToken, ensureConnectorOAuthResource } from "@/lib/connector/oauth";
import { connectorResource } from "@/lib/endpoints/app-origin";
import { TokenVerificationUnavailableError } from "@/lib/mcp-oauth/introspection";
import {
  MCP_RESOURCE_CLIENT_ID,
  mcpResourceClientSecret,
  registerProtectedResource,
} from "@/lib/mcp-oauth/provider-resource";

const origin = "http://localhost:3000";
const resource = connectorResource(`${origin}/api/auth`);

/** What Better Auth answers when the app introspects a token it has never issued. */
async function introspectUnknownToken() {
  const response = await auth.handler(
    new Request(`${origin}/api/auth/oauth2/introspect`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        token: "hqmcp_never-issued",
        client_id: MCP_RESOURCE_CLIENT_ID,
        client_secret: mcpResourceClientSecret(),
      }),
    }),
  );
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
}

/** The row as another deployment would have left it: same client, another auth secret. */
async function storeSecretFromAnotherAuthSecret() {
  const other = "another-deployment-auth-secret-0123456789";
  await db
    .update(mcpOAuthClient)
    .set({
      clientSecret: await symmetricEncrypt({ key: other, data: mcpResourceClientSecret(other) }),
    })
    .where(eq(mcpOAuthClient.clientId, MCP_RESOURCE_CLIENT_ID));
}

async function storedSecret() {
  const [row] = await db
    .select({ clientSecret: mcpOAuthClient.clientSecret })
    .from(mcpOAuthClient)
    .where(eq(mcpOAuthClient.clientId, MCP_RESOURCE_CLIENT_ID));
  return row?.clientSecret;
}

describe("the app's MCP resource client after the auth secret changes", () => {
  afterEach(async () => {
    vi.restoreAllMocks();
    // Other suites share this database and this client: leave it working.
    await ensureConnectorOAuthResource(resource);
  });

  it("introspects with the client it registered", async () => {
    await ensureConnectorOAuthResource(resource);
    expect(await introspectUnknownToken()).toEqual({ status: 200, body: { active: false } });
  });

  it("is refused while the stored secret is from another auth secret, and says so", async () => {
    await ensureConnectorOAuthResource(resource);
    await storeSecretFromAnotherAuthSecret();
    expect(await introspectUnknownToken()).toMatchObject({
      status: 400,
      body: { error: "invalid_client" },
    });

    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    // The app's own client is broken, not the token: unverifiable (503), not refused.
    await expect(authenticateConnectorToken("hqmcp_never-issued")).rejects.toBeInstanceOf(
      TokenVerificationUnavailableError,
    );
    expect(warn).toHaveBeenCalledWith("Connector token introspection was refused.", {
      code: "HQ_CLOUD_CONNECTOR_INTROSPECTION_REFUSED",
      status: 400,
      error: "invalid_client",
      description: "invalid client_secret",
    });
  });

  it("repairs the stored secret the next time a resource is registered", async () => {
    await ensureConnectorOAuthResource(resource);
    await storeSecretFromAnotherAuthSecret();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    await registerProtectedResource({
      identifier: resource,
      name: "hypequery connector",
      allowedScopes: ["data:read"],
    });

    expect(warn).toHaveBeenCalledWith("Replaced the MCP resource client's stored secret.", {
      code: "HQ_CLOUD_MCP_RESOURCE_CLIENT_SECRET_REPLACED",
    });
    expect(await introspectUnknownToken()).toEqual({ status: 200, body: { active: false } });
  });

  it("checks tokens past the introspection rate limit, so a busy agent isn't signed out", async () => {
    // 2026-12-03: one agent's parallel queries spent the shared 100-a-minute
    // introspection limit, and every later token was refused as invalid.
    await ensureConnectorOAuthResource(resource);
    // Better Auth limits only in production by default; on here, as in prod.
    const context = await auth.$context;
    const enabled = context.rateLimit.enabled;
    context.rateLimit.enabled = true;
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const burst = await Promise.allSettled(
      Array.from({ length: 150 }, () => authenticateConnectorToken("hqmcp_never-issued")),
    ).finally(() => {
      context.rateLimit.enabled = enabled;
    });
    // Each never-issued token is checked and refused (inactive), never left
    // unverifiable by a 429.
    expect(burst.every((result) => result.status === "fulfilled" && result.value === null)).toBe(
      true,
    );
    expect(warn).not.toHaveBeenCalledWith(
      "Connector token introspection was refused.",
      expect.anything(),
    );
  });

  it("leaves a current secret alone", async () => {
    await ensureConnectorOAuthResource(resource);
    const before = await storedSecret();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    await ensureConnectorOAuthResource(resource);

    expect(await storedSecret()).toBe(before);
    expect(warn).not.toHaveBeenCalled();
  });
});

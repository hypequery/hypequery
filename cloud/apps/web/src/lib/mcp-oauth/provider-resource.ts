import { createHmac } from "node:crypto";
import { symmetricDecrypt, symmetricEncrypt } from "better-auth/crypto";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { mcpOAuthClient, oauthClientResource, oauthResource, projects } from "@/db/schema";
import { serverEnvironment } from "@/lib/config/server-environment";
import { protocolNameOfTarget } from "@/lib/projects/protocol-target";
import { resolveMcpResource } from "./resource";

export const MCP_RESOURCE_CLIENT_ID = "hypequery-cloud-mcp-resource";

/** Only the app server can derive this confidential introspection credential. */
export function mcpResourceClientSecret(authSecret = serverEnvironment().authSecret) {
  return createHmac("sha256", authSecret)
    .update("hypequery:mcp:resource-client:v1")
    .digest("base64url");
}

/** True when the stored copy still decrypts, under today's auth secret, to today's credential. */
async function storedSecretIsCurrent(stored: string | null, authSecret: string): Promise<boolean> {
  if (!stored) return false;
  try {
    return (
      (await symmetricDecrypt({ key: authSecret, data: stored })) ===
      mcpResourceClientSecret(authSecret)
    );
  } catch {
    // Encrypted under another key: Better Auth can't read it either.
    return false;
  }
}

/**
 * Creates the app's resource-server client, or repairs its stored secret.
 *
 * The secret is derived from the auth secret and stored encrypted under it,
 * so a row written under a different `BETTER_AUTH_SECRET` (a rotation, or a
 * database carried to a new host) no longer matches. Better Auth then refuses
 * every introspection as `invalid_client` and every connector and MCP token
 * gets a bare 401. Leaving the old row in place made that permanent.
 */
async function ensureResourceClient(authSecret: string, authURL: string, now: Date): Promise<void> {
  const storedSecret = await symmetricEncrypt({
    key: authSecret,
    data: mcpResourceClientSecret(authSecret),
  });
  const inserted = await db
    .insert(mcpOAuthClient)
    .values({
      id: crypto.randomUUID(),
      clientId: MCP_RESOURCE_CLIENT_ID,
      clientSecret: storedSecret,
      name: "Hypequery MCP resource server",
      redirectUris: [`${new URL(authURL).origin}/oauth-resource-client/callback`],
      tokenEndpointAuthMethod: "client_secret_post",
      applicationType: "web",
      grantTypes: ["client_credentials"],
      clientCredentialsScopes: [],
      createdAt: now,
      updatedAt: now,
    })
    .onConflictDoNothing({ target: mcpOAuthClient.clientId })
    .returning({ id: mcpOAuthClient.id });
  if (inserted.length > 0) return;

  const [existing] = await db
    .select({ clientSecret: mcpOAuthClient.clientSecret })
    .from(mcpOAuthClient)
    .where(eq(mcpOAuthClient.clientId, MCP_RESOURCE_CLIENT_ID))
    .limit(1);
  if (await storedSecretIsCurrent(existing?.clientSecret ?? null, authSecret)) return;
  await db
    .update(mcpOAuthClient)
    .set({ clientSecret: storedSecret, updatedAt: now })
    .where(eq(mcpOAuthClient.clientId, MCP_RESOURCE_CLIENT_ID));
  console.warn("Replaced the MCP resource client's stored secret.", {
    code: "HQ_CLOUD_MCP_RESOURCE_CLIENT_SECRET_REPLACED",
  });
}

/**
 * Better Auth keeps its resource registry in the database. Create an entry
 * only for a real project, and link the app's own resource-server
 * client so it may introspect tokens for that target.
 */
export async function ensureMcpOAuthResource(resource: string): Promise<boolean> {
  const environment = serverEnvironment();
  const parsed = await resolveMcpResource(resource, environment.authURL);
  const protocolName = parsed ? protocolNameOfTarget(parsed.target) : null;
  if (!parsed || protocolName === null) return false;
  const targets = await db
    .select({ id: projects.id })
    .from(projects)
    .where(eq(projects.protocolName, protocolName))
    .limit(1);
  if (targets.length === 0) return false;

  await registerProtectedResource({
    identifier: parsed.resource,
    name: `${protocolName} MCP`,
    allowedScopes: ["mcp:invoke", "offline_access"],
  });
  return true;
}

/**
 * Registers one OAuth protected resource with Better Auth and links the app's
 * resource-server client to it, so that client may introspect its tokens.
 * Idempotent; used for deployment targets and the member connector.
 */
export async function registerProtectedResource(resource: {
  readonly identifier: string;
  readonly name: string;
  readonly allowedScopes: readonly string[];
}): Promise<void> {
  const environment = serverEnvironment();
  const now = new Date();
  await db
    .insert(oauthResource)
    .values({
      id: crypto.randomUUID(),
      identifier: resource.identifier,
      name: resource.name,
      allowedScopes: [...resource.allowedScopes],
      createdAt: now,
      updatedAt: now,
    })
    .onConflictDoNothing({ target: oauthResource.identifier });

  await ensureResourceClient(environment.authSecret, environment.authURL, now);
  await db
    .insert(oauthClientResource)
    .values({
      id: crypto.randomUUID(),
      clientId: MCP_RESOURCE_CLIENT_ID,
      resourceId: resource.identifier,
      createdAt: now,
    })
    .onConflictDoNothing({
      target: [oauthClientResource.clientId, oauthClientResource.resourceId],
    });
}

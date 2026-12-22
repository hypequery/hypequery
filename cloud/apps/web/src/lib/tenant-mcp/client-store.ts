import { and, count, eq, lt, sql } from "drizzle-orm";
import { db } from "@/db";
import { tenantMcpClients } from "@/db/schema";
import { publicHttpsGet } from "@/lib/http/public-https-get";
import {
  clientMetadataDocumentSchema,
  isClientMetadataDocumentUrl,
  type PresentedClient,
  type TenantMcpClientAuthMethod,
  type TenantMcpRegistration,
} from "./client-registration";
import { constantTimeEqual, hashTenantMcpSecret, issueTenantMcpSecret } from "./tokens";

/** Registration is unauthenticated (RFC 7591), so each project's list is bounded. */
export const MAX_TENANT_MCP_CLIENTS = 5_000;
const MAX_METADATA_DOCUMENT_BYTES = 5 * 1024;
const METADATA_DOCUMENT_TIMEOUT_MS = 3_000;
/** A registered client that has no grant and no sign-in in flight after this long is dropped once the cap is hit. */
const UNUSED_CLIENT_TTL_MS = 24 * 60 * 60 * 1_000;

export type TenantMcpClient = {
  readonly clientId: string;
  readonly clientName: string;
  readonly redirectUris: readonly string[];
  readonly tokenEndpointAuthMethod: TenantMcpClientAuthMethod;
  readonly hashedSecret: string | null;
};

export class TenantMcpClientLimitError extends Error {}

/** Registers an MCP client; a confidential one gets a secret, returned only now. */
export async function registerTenantMcpClient(
  projectId: string,
  registration: TenantMcpRegistration,
) {
  if ((await countClients(projectId)) >= MAX_TENANT_MCP_CLIENTS) {
    await deleteUnusedClients(projectId);
    if ((await countClients(projectId)) >= MAX_TENANT_MCP_CLIENTS) {
      throw new TenantMcpClientLimitError();
    }
  }

  const clientId = `hqmci_${crypto.randomUUID().replace(/-/g, "")}`;
  const confidential = registration.token_endpoint_auth_method !== "none";
  const secret = confidential ? issueTenantMcpSecret("clientSecret") : null;
  const clientName = registration.client_name ?? "MCP client";
  const redirectUris = [...new Set(registration.redirect_uris)];
  const [row] = await db
    .insert(tenantMcpClients)
    .values({
      id: clientId,
      projectId,
      clientName,
      redirectUris,
      tokenEndpointAuthMethod: registration.token_endpoint_auth_method,
      hashedSecret: secret?.hash ?? null,
    })
    .returning({ createdAt: tenantMcpClients.createdAt });
  return {
    client_id: clientId,
    client_id_issued_at: Math.floor(row!.createdAt.getTime() / 1_000),
    ...(secret ? { client_secret: secret.secret, client_secret_expires_at: 0 } : {}),
    client_name: clientName,
    redirect_uris: redirectUris,
    token_endpoint_auth_method: registration.token_endpoint_auth_method,
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
  };
}

async function countClients(projectId: string) {
  const [{ total } = { total: 0 }] = await db
    .select({ total: count() })
    .from(tenantMcpClients)
    .where(eq(tenantMcpClients.projectId, projectId));
  return total;
}

/**
 * Registration is open, so the cap alone would let anyone fill it for good.
 * Once it is reached, clients registered over a day ago that no grant or
 * pending sign-in names are dropped; their owners register again.
 */
export async function deleteUnusedClients(projectId: string, now = new Date()) {
  await db.delete(tenantMcpClients).where(
    and(
      eq(tenantMcpClients.projectId, projectId),
      lt(tenantMcpClients.createdAt, new Date(now.getTime() - UNUSED_CLIENT_TTL_MS)),
      sql`NOT EXISTS (
          SELECT 1 FROM tenant_mcp_grant g
          WHERE g.project_id = ${tenantMcpClients.projectId} AND g.client_id = ${tenantMcpClients.id}
        )`,
      sql`NOT EXISTS (
          SELECT 1 FROM tenant_mcp_authorization a
          WHERE a.project_id = ${tenantMcpClients.projectId} AND a.client_id = ${tenantMcpClients.id}
            AND a.expires_at > ${now.toISOString()}::timestamptz
        )`,
    ),
  );
}

export type FetchDocument = (url: string) => Promise<string>;

const fetchMetadataDocument: FetchDocument = (url) =>
  publicHttpsGet(url, {
    maxBytes: MAX_METADATA_DOCUMENT_BYTES,
    timeoutMs: METADATA_DOCUMENT_TIMEOUT_MS,
  });

/**
 * The client a `client_id` names: one registered in this project, or a
 * client ID metadata document fetched (through the public-address guard)
 * from the URL that is its ID. A document must name itself as `client_id`,
 * and such clients are public: they prove nothing but PKCE.
 */
export async function resolveTenantMcpClient(
  projectId: string,
  clientId: string,
  fetchDocument: FetchDocument = fetchMetadataDocument,
): Promise<TenantMcpClient | null> {
  if (isClientMetadataDocumentUrl(clientId)) {
    let document: unknown;
    try {
      document = JSON.parse(await fetchDocument(clientId));
    } catch {
      return null;
    }
    const parsed = clientMetadataDocumentSchema.safeParse(document);
    if (!parsed.success || parsed.data.client_id !== clientId) return null;
    return {
      clientId,
      clientName: parsed.data.client_name ?? new URL(clientId).host,
      redirectUris: parsed.data.redirect_uris,
      tokenEndpointAuthMethod: "none",
      hashedSecret: null,
    };
  }
  if (!/^hqmci_[0-9a-f]{32}$/.test(clientId)) return null;
  const [row] = await db
    .select({
      clientId: tenantMcpClients.id,
      clientName: tenantMcpClients.clientName,
      redirectUris: tenantMcpClients.redirectUris,
      tokenEndpointAuthMethod: tenantMcpClients.tokenEndpointAuthMethod,
      hashedSecret: tenantMcpClients.hashedSecret,
    })
    .from(tenantMcpClients)
    .where(and(eq(tenantMcpClients.id, clientId), eq(tenantMcpClients.projectId, projectId)))
    .limit(1);
  return row ?? null;
}

/**
 * Whether the request authenticated as `clientId`. A confidential client
 * must present its secret with the method it registered; a public one must
 * present none.
 */
export async function authenticateTenantMcpClient(
  projectId: string,
  clientId: string,
  presented: PresentedClient,
  resolve: typeof resolveTenantMcpClient = resolveTenantMcpClient,
): Promise<boolean> {
  if (presented.clientId !== clientId) return false;
  if (presented.method === "none") {
    // A public client: nothing to check beyond what the grant already binds.
    if (isClientMetadataDocumentUrl(clientId)) return true;
    const client = await resolve(projectId, clientId);
    return client?.tokenEndpointAuthMethod === "none";
  }
  if (isClientMetadataDocumentUrl(clientId)) return false;
  const client = await resolve(projectId, clientId);
  if (!client?.hashedSecret || client.tokenEndpointAuthMethod !== presented.method) return false;
  return constantTimeEqual(
    hashTenantMcpSecret("clientSecret", presented.clientSecret ?? ""),
    client.hashedSecret,
  );
}

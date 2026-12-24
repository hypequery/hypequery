import { isCredentialActive } from "@/components/credentials/credential-status";
import type { ApiCredential } from "@/components/credentials/keys-model";
import type { TenantMcpGrant } from "@/lib/customer-access/client";

/** The ways one customer reaches its data outside your app's own requests. */
export interface CustomerConnections {
  /** Its users signed in to MCP through your login; null when not readable. */
  readonly mcpUsers: number | null;
  /** Active API keys bound to it; null when not readable. */
  readonly apiKeys: number | null;
  /** Active member MCP connections approved for it. */
  readonly mcpConnections: number;
}

/** An active key or MCP connection bound to this customer by its ID. */
export function boundTo(credential: ApiCredential, tenantKey: string, now = Date.now()) {
  return (
    credential.tenantAuthority.kind === "bound" &&
    credential.tenantAuthority.tenants.includes(tenantKey) &&
    isCredentialActive(credential, now)
  );
}

/** Active API keys trusted to act for any customer, which reach this one too. */
export function anyCustomerKeys(credentials: readonly ApiCredential[], now = Date.now()) {
  return credentials.filter(
    (credential) =>
      credential.kind === "server" &&
      credential.tenantAuthority.kind === "trusted-server" &&
      isCredentialActive(credential, now),
  );
}

/** Each customer's connections, by customer ID; `null` lists are the ones the member can't read. */
export function connectionsByCustomer(
  tenantKeys: readonly string[],
  grants: readonly TenantMcpGrant[] | null,
  credentials: readonly ApiCredential[] | null,
  now = Date.now(),
): ReadonlyMap<string, CustomerConnections> {
  const result = new Map<string, CustomerConnections>();
  for (const tenantKey of tenantKeys) {
    const bound = credentials?.filter((credential) => boundTo(credential, tenantKey, now)) ?? [];
    result.set(tenantKey, {
      mcpUsers: grants ? grants.filter((grant) => grant.tenantKey === tenantKey).length : null,
      apiKeys: credentials
        ? bound.filter((credential) => credential.kind === "server").length
        : null,
      mcpConnections: bound.filter((credential) => credential.kind === "oauth").length,
    });
  }
  return result;
}

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** "3 MCP users · 1 API key", or "No MCP users or keys" when nothing connects outside your app. */
export function accessSummary(connections: CustomerConnections | undefined) {
  if (!connections) return "—";
  const parts = [
    connections.mcpUsers ? count(connections.mcpUsers, "MCP user", "MCP users") : null,
    connections.apiKeys ? count(connections.apiKeys, "API key", "API keys") : null,
    connections.mcpConnections
      ? count(connections.mcpConnections, "MCP connection", "MCP connections")
      : null,
  ].filter(Boolean);
  if (parts.length) return parts.join(" · ");
  // Nothing found, but only say so when both lists were read.
  return connections.mcpUsers === null || connections.apiKeys === null
    ? "—"
    : "No MCP users or keys";
}

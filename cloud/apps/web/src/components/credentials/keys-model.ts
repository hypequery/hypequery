import { MCP_REQUIRED_SCOPE } from "@/lib/endpoints/mcp-scope";
import { isCredentialActive } from "./credential-status";

/** Every secret on the Keys page, by what it's for. */
export type KeyType = "api" | "deploy" | "signing" | "mcp";

export const KEY_TYPE_LABELS: Readonly<Record<KeyType, string>> = {
  api: "API key",
  deploy: "Deploy key",
  signing: "Signing key",
  mcp: "MCP connection",
};

/** One line each, for the create dialog and the type filter. */
export const KEY_TYPE_DESCRIPTIONS: Readonly<Record<Exclude<KeyType, "mcp">, string>> = {
  api: "Your server queries your published data and MCP, or mints tokens for your users.",
  deploy: "The CLI or CI publishes data models to this project.",
  signing: "Your server signs short-lived tokens for its users itself, with no call to hypequery.",
};

/** Where the secret goes, as the docs and SDKs name it. */
export const KEY_SECRET_NAMES: Readonly<Record<Exclude<KeyType, "mcp">, string>> = {
  api: "HYPEQUERY_API_KEY",
  deploy: "HYPEQUERY_API_TOKEN",
  signing: "HYPEQUERY_AGENT_KEY",
};

export type KeyStatus = "active" | "expired" | "revoked";

export interface KeyRow {
  readonly id: string;
  readonly type: KeyType;
  readonly name: string;
  /** The part of the secret that's safe to show: a token prefix or a key id. */
  readonly hint: string;
  /** What the key can reach, in a few words. */
  readonly access: string;
  readonly createdAt: string;
  readonly expiresAt: string | null;
  readonly lastUsedAt: string | null;
  readonly revokedAt: string | null;
}

export type ApiCredential = {
  id: string;
  label: string;
  kind: "server" | "oauth";
  roles: string[];
  scopes: string[];
  tenantAuthority: { kind: "trusted-server" } | { kind: "bound"; tenants: string[] };
  tokenPrefix: string;
  createdAt: string;
  expiresAt: string | null;
  lastUsedAt: string | null;
  revokedAt: string | null;
};

export type DeployCredential = {
  id: string;
  label: string;
  scope: string;
  tokenPrefix: string;
  createdAt: string;
  expiresAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
};

export type SigningKey = {
  id: string;
  kid: string;
  label: string;
  createdAt: string;
  revokedAt: string | null;
};

function customers(authority: ApiCredential["tenantAuthority"]) {
  if (authority.kind === "trusted-server") return "Any customer";
  if (authority.tenants.length === 0) return "No customers";
  if (authority.tenants.length === 1) return `Customer ${authority.tenants[0]}`;
  return `${authority.tenants.length} customers`;
}

/** "Any customer · MCP · roles: finance", the API key's reach in one line. */
export function apiKeyAccess(
  credential: Pick<ApiCredential, "roles" | "scopes" | "tenantAuthority">,
) {
  const otherScopes = credential.scopes.filter((scope) => scope !== MCP_REQUIRED_SCOPE);
  return [
    customers(credential.tenantAuthority),
    credential.scopes.includes(MCP_REQUIRED_SCOPE) ? "MCP" : null,
    credential.roles.length ? `roles: ${credential.roles.join(", ")}` : null,
    otherScopes.length ? `scopes: ${otherScopes.join(", ")}` : null,
  ]
    .filter(Boolean)
    .join(" · ");
}

export function apiKeyRow(credential: ApiCredential): KeyRow {
  return {
    id: credential.id,
    type: credential.kind === "oauth" ? "mcp" : "api",
    name: credential.label,
    hint: credential.kind === "oauth" ? "Signed in with OAuth" : `${credential.tokenPrefix}…`,
    access: apiKeyAccess(credential),
    createdAt: credential.createdAt,
    expiresAt: credential.expiresAt,
    lastUsedAt: credential.lastUsedAt,
    revokedAt: credential.revokedAt,
  };
}

export function deployKeyRow(credential: DeployCredential): KeyRow {
  return {
    id: credential.id,
    type: "deploy",
    name: credential.label,
    hint: `${credential.tokenPrefix}…`,
    access: "Publishes data models",
    createdAt: credential.createdAt,
    expiresAt: credential.expiresAt,
    lastUsedAt: credential.lastUsedAt,
    revokedAt: credential.revokedAt,
  };
}

export function signingKeyRow(key: SigningKey): KeyRow {
  return {
    id: key.id,
    type: "signing",
    name: key.label,
    hint: key.kid,
    access: "Signs end-user tokens",
    createdAt: key.createdAt,
    expiresAt: null,
    lastUsedAt: null,
    revokedAt: key.revokedAt,
  };
}

export function keyStatus(
  row: Pick<KeyRow, "expiresAt" | "revokedAt">,
  now = Date.now(),
): KeyStatus {
  if (row.revokedAt) return "revoked";
  return isCredentialActive(row, now) ? "active" : "expired";
}

/** An active key this close to expiry is flagged, so it can be replaced first. */
export const EXPIRY_WARNING_DAYS = 14;

/** Whole days until an active key expires, when that's within the warning window. */
export function daysUntilExpiry(row: Pick<KeyRow, "expiresAt" | "revokedAt">, now = Date.now()) {
  if (!row.expiresAt || keyStatus(row, now) !== "active") return null;
  const days = Math.ceil((new Date(row.expiresAt).getTime() - now) / 86_400_000);
  return days <= EXPIRY_WARNING_DAYS ? days : null;
}

export interface KeyFilters {
  readonly query: string;
  readonly type: KeyType | "all";
  readonly status: "active" | "all";
}

export function filterKeys(rows: readonly KeyRow[], filters: KeyFilters, now = Date.now()) {
  const query = filters.query.trim().toLowerCase();
  return rows
    .filter((row) => filters.type === "all" || row.type === filters.type)
    .filter((row) => filters.status === "all" || keyStatus(row, now) === "active")
    .filter(
      (row) =>
        !query ||
        row.name.toLowerCase().includes(query) ||
        row.hint.toLowerCase().includes(query) ||
        row.access.toLowerCase().includes(query),
    )
    .sort(
      (a, b) =>
        Number(keyStatus(b, now) === "active") - Number(keyStatus(a, now) === "active") ||
        b.createdAt.localeCompare(a.createdAt),
    );
}

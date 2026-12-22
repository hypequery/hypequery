import type { KeyPolicy } from "@/lib/gateway-credentials/key-policy";
import { requestJson } from "@/lib/client/fetch";
import type { CustomerAccessMode } from "./access-mode";
import type { ProveResult } from "./prove";
import type { EndUserSummary } from "@/lib/embed-access/end-users";

export type { EndUserSummary };

/** What GET /api/embed/access answers: the step's recorded state and the values it shows. */
export interface CustomerAccessView {
  readonly access: {
    readonly mode: CustomerAccessMode | null;
    readonly completedAt: string | null;
    readonly credential: {
      readonly id: string;
      readonly label: string;
      readonly tokenPrefix: string;
      readonly active: boolean;
    } | null;
  };
  /** The live release, or null before the first publish. */
  readonly release: string | null;
  readonly customerOrigin: string;
  /** A customer-scoped dataset and a query on it, for the snippets and prompts. */
  readonly dataset: {
    readonly name: string;
    readonly path: string;
    readonly body: Readonly<Record<string, unknown>>;
  } | null;
  /** The roles and scopes the live release's datasets ask for; null before the first publish. */
  readonly keyPolicy: KeyPolicy | null;
}

export interface PermissionSetSummary {
  readonly id: string;
  readonly name: string;
  readonly label: string;
  readonly datasets: unknown;
}

export interface IssuerView {
  readonly issuer: {
    readonly issuer: string;
    readonly audience: string;
    readonly jwksUri: string;
    readonly algorithms: readonly string[];
    readonly tenantClaim: string;
    readonly defaultPermissionSetId: string | null;
    readonly maxTokenLifetimeSeconds: number;
    readonly revision: number;
  } | null;
  readonly health: {
    readonly credential: "active" | "revoked-or-expired";
    readonly permissionSet: "ok" | "missing";
  } | null;
  readonly access: {
    readonly managed: boolean;
    readonly roles: readonly string[];
    readonly scopes: readonly string[];
  } | null;
}

export interface EmbedSettingsView {
  readonly allowedOrigins: readonly string[];
  readonly tenantRegistration: "automatic" | "listed";
  readonly revision: number;
}

/** A managed signing key, as GET /api/embed/signing-keys lists it: public parts only. */
export interface SigningKeyView {
  readonly id: string;
  readonly kid: string;
  readonly label: string;
  readonly publicJwk: Readonly<Record<string, string>>;
  readonly createdAt: string;
  readonly revokedAt: string | null;
  readonly active: boolean;
}

/** What a backend minting tokens needs besides the private key. */
export interface SigningKeyTokenShape {
  readonly audience: string;
  readonly claims: {
    readonly subject: string;
    readonly tenant: string;
    readonly permissionSet: string;
    readonly constraints: string;
  };
  readonly maxLifetimeSeconds: number;
}

/** OIDC sign-in for tenants' MCP users, as GET /api/embed/oidc-client answers. */
export interface TenantSignInView {
  readonly client: {
    readonly issuer: string;
    readonly clientId: string;
    readonly scopes: readonly string[];
    readonly revision: number;
  } | null;
  readonly redirectUri?: string;
  readonly mcpUrl?: string;
}

/** One tenant user's MCP connection. */
export interface TenantMcpGrant {
  readonly id: string;
  readonly tenantKey: string;
  readonly tenantName: string | null;
  readonly subject: string;
  readonly subjectLabel: string | null;
  readonly permissionSet: string;
  readonly clientName: string;
  readonly authenticatedAt: string;
  readonly lastUsedAt: string | null;
}

/** One of the project's customers (an `embed_tenant`), as the tenants routes answer. */
export interface CustomerView {
  readonly id: string;
  readonly tenantKey: string;
  readonly displayName: string;
  readonly enabled: boolean;
}

/** Per-customer limits; null is the default. */
export interface TenantLimitValues {
  readonly requestsPerMinute: number | null;
  readonly dailyExecutions: number | null;
  readonly chatTokensPerMonth: number | null;
}

export interface TenantLimitsView {
  readonly limits: TenantLimitValues;
  readonly defaults: { readonly [K in keyof TenantLimitValues]: number };
}

const request = requestJson;

const send = (method: string, body: unknown): RequestInit => ({
  method,
  body: JSON.stringify(body),
});

/** The tenant MCP and limits sections said "Something went wrong." for a body without an error. */
const tenantFallback = { fallback: "Something went wrong." };

/** The app routes the Customer access step reads and writes. */
export const customerAccessApi = {
  read: () => request<CustomerAccessView>("/api/embed/access"),
  chooseMode: (mode: CustomerAccessMode, key?: { roles: string[]; scopes: string[] }) =>
    request<Pick<CustomerAccessView, "access"> & { token?: string }>(
      "/api/embed/access",
      send("PUT", { mode, ...(key ? { key } : {}) }),
    ),
  readIssuer: () => request<IssuerView>("/api/embed/jwt-issuer"),
  saveIssuer: (body: Record<string, unknown>) =>
    request<{ issuer: NonNullable<IssuerView["issuer"]> }>(
      "/api/embed/jwt-issuer",
      send("PUT", body),
    ),
  permissionSets: async () =>
    (await request<{ permissionSets: PermissionSetSummary[] }>("/api/embed/permission-sets"))
      .permissionSets,
  /** The default set decision 2 describes: every published dataset, every field. */
  createAllDatasetsSet: async () =>
    (
      await request<{ permissionSet: PermissionSetSummary }>(
        "/api/embed/permission-sets",
        send("POST", { name: "all-datasets", label: "All datasets", datasets: "*" }),
      )
    ).permissionSet,
  settings: async () =>
    (await request<{ settings: EmbedSettingsView }>("/api/embed/settings")).settings,
  saveSettings: async (body: {
    allowedOrigins: readonly string[];
    expectedRevision: number;
    tenantRegistration: "automatic" | "listed";
  }) =>
    (await request<{ settings: EmbedSettingsView }>("/api/embed/settings", send("PUT", body)))
      .settings,
  tenants: async () =>
    (await request<{ tenants: { tenantKey: string; enabled: boolean }[] }>("/api/embed/tenants"))
      .tenants,
  signingKeys: () =>
    request<SigningKeyTokenShape & { keys: SigningKeyView[] }>("/api/embed/signing-keys"),
  createSigningKey: (body: { label: string; roles: string[]; scopes: string[] }) =>
    request<SigningKeyTokenShape & { key: SigningKeyView; privateKey: string }>(
      "/api/embed/signing-keys",
      send("POST", body),
    ),
  revokeSigningKey: (id: string) =>
    request<{ revoked: true }>(`/api/embed/signing-keys/${encodeURIComponent(id)}`, {
      method: "DELETE",
    }),
  prove: async (body: {
    tenantId: string | null;
    origin: string | null;
    permissionSetId: string | null;
    sampleToken: string | null;
  }) =>
    (await request<{ result: ProveResult }>("/api/onboarding/access/prove", send("POST", body)))
      .result,
  tenantSignIn: () =>
    request<TenantSignInView>("/api/embed/oidc-client", undefined, tenantFallback),
  saveTenantSignIn: (body: {
    issuer: string;
    clientId: string;
    clientSecret?: string;
    expectedRevision?: number;
  }) => request<TenantSignInView>("/api/embed/oidc-client", send("PUT", body), tenantFallback),
  /** Ends every tenant MCP connection with it. */
  removeTenantSignIn: () =>
    request<{ deleted: true }>("/api/embed/oidc-client", { method: "DELETE" }, tenantFallback),
  /** One customer's users and what they've done (`embed:manage`). */
  tenantUsers: async (tenantId: string) =>
    (
      await request<{ users: EndUserSummary[] }>(
        `/api/embed/tenants/${encodeURIComponent(tenantId)}/users`,
        undefined,
        tenantFallback,
      )
    ).users,
  tenantMcpGrants: async () =>
    (
      await request<{ grants: TenantMcpGrant[] }>(
        "/api/embed/mcp-grants",
        undefined,
        tenantFallback,
      )
    ).grants,
  revokeTenantMcpGrant: (id: string) =>
    request<{ revoked: true }>(
      `/api/embed/mcp-grants/${encodeURIComponent(id)}`,
      { method: "DELETE" },
      tenantFallback,
    ),
  /** Ends every MCP connection of one customer. */
  revokeTenantMcpGrants: (tenantKey: string) =>
    request<{ revoked: unknown }>(
      `/api/embed/mcp-grants?tenantKey=${encodeURIComponent(tenantKey)}`,
      { method: "DELETE" },
      tenantFallback,
    ),
  /** Settings › Customer access › Customers: the list, one customer's page, and its changes. */
  customers: async () => (await request<{ tenants: CustomerView[] }>("/api/embed/tenants")).tenants,
  customer: async (id: string) =>
    (await request<{ tenant: CustomerView }>(`/api/embed/tenants/${encodeURIComponent(id)}`))
      .tenant,
  addCustomer: async (body: { tenantKey: string; displayName: string }) =>
    (await request<{ tenant: CustomerView }>("/api/embed/tenants", send("POST", body))).tenant,
  /** Disabling ends the customer's MCP sign-ins. */
  setCustomerEnabled: async (id: string, enabled: boolean) =>
    (
      await request<{ tenant: CustomerView }>(
        `/api/embed/tenants/${encodeURIComponent(id)}`,
        send("PATCH", { enabled }),
      )
    ).tenant,
  /** Deletes its users' threads and analyses and ends their MCP sign-ins. */
  removeCustomer: (id: string) =>
    request<{ deleted: true }>(`/api/embed/tenants/${encodeURIComponent(id)}`, {
      method: "DELETE",
    }),
  /** What the assistant is told about this customer. */
  customerNote: async (id: string) =>
    (await request<{ note: string | null }>(`/api/embed/tenants/${encodeURIComponent(id)}/context`))
      .note,
  tenantLimits: () =>
    request<TenantLimitsView>("/api/embed/tenant-limits", undefined, tenantFallback),
  saveTenantLimits: (body: TenantLimitValues) =>
    request<TenantLimitsView>("/api/embed/tenant-limits", send("PUT", body), tenantFallback),
};

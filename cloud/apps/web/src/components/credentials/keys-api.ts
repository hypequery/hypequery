import { customerAccessApi } from "@/lib/customer-access/client";
import type { ApiCredential, DeployCredential, SigningKey } from "./keys-model";

async function request<T>(path: string, init: RequestInit | undefined, fallback: string) {
  const response = await fetch(path, { cache: "no-store", ...init });
  const body = (await response.json().catch(() => ({}))) as T & { error?: string };
  if (!response.ok) throw new Error(body.error ?? fallback);
  return body;
}

const post = (body: unknown): RequestInit => ({
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body),
});

export interface ApiKeyInput {
  readonly label: string;
  readonly roles: readonly string[];
  readonly scopes: readonly string[];
  readonly tenantAuthority:
    | { readonly kind: "trusted-server" }
    | { readonly kind: "bound"; readonly tenants: readonly string[] };
  readonly expiresInDays: number;
}

/** The Keys page's reads and writes: API keys (with MCP connections), deploy keys, signing keys. */
export const keysApi = {
  apiKeys: async () =>
    (
      await request<{ credentials: ApiCredential[] }>(
        "/api/gateway-credentials",
        undefined,
        "Could not load API keys.",
      )
    ).credentials,
  deployKeys: async () =>
    (
      await request<{ credentials: DeployCredential[] }>(
        "/api/deployment-credentials",
        undefined,
        "Could not load deploy keys.",
      )
    ).credentials,
  signingKeys: async (): Promise<SigningKey[]> =>
    (await customerAccessApi.signingKeys()).keys.map((key) => ({ ...key })),

  createApiKey: async (input: ApiKeyInput) =>
    (
      await request<{ credential: ApiCredential & { token: string } }>(
        "/api/gateway-credentials",
        post(input),
        "Could not create the API key.",
      )
    ).credential,
  createDeployKey: async (label: string) =>
    (
      await request<{ credential: DeployCredential & { token: string } }>(
        "/api/deployment-credentials",
        post({ label }),
        "Could not create the deploy key.",
      )
    ).credential,
  createSigningKey: (input: { label: string; roles: string[]; scopes: string[] }) =>
    customerAccessApi.createSigningKey(input),

  revoke: async (type: "api" | "mcp" | "deploy" | "signing", id: string) => {
    if (type === "signing") {
      await customerAccessApi.revokeSigningKey(id);
      return;
    }
    const base = type === "deploy" ? "/api/deployment-credentials" : "/api/gateway-credentials";
    await request<{ revoked: true }>(
      `${base}/${encodeURIComponent(id)}`,
      { method: "DELETE" },
      "Could not revoke the key.",
    );
  },
};

import { requestJson, withJson } from "@/lib/client/fetch";
import { customerAccessApi } from "@/lib/customer-access/client";
import type { ApiCredential, DeployCredential, SigningKey } from "./keys-model";

const API_KEYS = "/api/gateway-credentials";
const DEPLOY_KEYS = "/api/deployment-credentials";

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
      await requestJson<{ credentials: ApiCredential[] }>(API_KEYS, undefined, {
        fallback: "Could not load API keys.",
      })
    ).credentials,
  deployKeys: async () =>
    (
      await requestJson<{ credentials: DeployCredential[] }>(DEPLOY_KEYS, undefined, {
        fallback: "Could not load deploy keys.",
      })
    ).credentials,
  signingKeys: async (): Promise<SigningKey[]> =>
    (await customerAccessApi.signingKeys()).keys.map((key) => ({ ...key })),

  createApiKey: async (input: ApiKeyInput) =>
    (
      await requestJson<{ credential: ApiCredential & { token: string } }>(
        API_KEYS,
        withJson("POST", input),
        { fallback: "Could not create the API key." },
      )
    ).credential,
  createDeployKey: async (label: string) =>
    (
      await requestJson<{ credential: DeployCredential & { token: string } }>(
        DEPLOY_KEYS,
        withJson("POST", { label }),
        { fallback: "Could not create the deploy key." },
      )
    ).credential,
  createSigningKey: (input: { label: string; roles: string[]; scopes: string[] }) =>
    customerAccessApi.createSigningKey(input),

  revoke: async (type: "api" | "mcp" | "deploy" | "signing", id: string) => {
    if (type === "signing") {
      await customerAccessApi.revokeSigningKey(id);
      return;
    }
    const base = type === "deploy" ? DEPLOY_KEYS : API_KEYS;
    await requestJson(
      `${base}/${encodeURIComponent(id)}`,
      { method: "DELETE" },
      { fallback: "Could not revoke the key." },
    );
  },
};

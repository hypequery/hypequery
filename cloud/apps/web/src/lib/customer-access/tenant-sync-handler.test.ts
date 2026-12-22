import { describe, expect, it, vi } from "vitest";
import { projectProtocolTarget } from "@/lib/projects/protocol-target";

vi.mock("@/lib/gateway-credentials/store", () => ({ authenticateGatewayCredential: vi.fn() }));
vi.mock("./tenant-service", () => ({ syncTenants: vi.fn() }));

import type { AuthenticatedGatewayCredential } from "@/lib/gateway-credentials/store";
import { handleEmbedTenantSyncRequest } from "./tenant-sync-handler";

const TARGET = projectProtocolTarget("acme-analytics");
const KEY = `hqgw_v1_${"a".repeat(43)}`;

function credential(
  overrides: Partial<AuthenticatedGatewayCredential> = {},
): AuthenticatedGatewayCredential {
  return {
    credentialId: "cred-1",
    projectId: "proj-1",
    kind: "server",
    roles: [],
    scopes: [],
    tenantAuthority: { kind: "trusted-server" },
    ...overrides,
  };
}

const open = { acquire: vi.fn(async () => ({ allowed: true as const, release: vi.fn() })) };

async function sync(
  body: unknown,
  found: AuthenticatedGatewayCredential | null = credential(),
  limiter: { acquire: ReturnType<typeof vi.fn> } = open,
) {
  const store = vi.fn(async () => ({ created: 1, updated: 1 }));
  const response = await handleEmbedTenantSyncRequest(
    new Request("https://acme.hypequery.app/embed/tenants", {
      method: "POST",
      headers: { authorization: `Bearer ${KEY}` },
      body: typeof body === "string" ? body : JSON.stringify(body),
    }),
    TARGET,
    { authenticate: vi.fn(async () => found) as never, sync: store, limiter: limiter as never },
  );
  return { response, store };
}

const TENANTS = {
  tenants: [
    { id: "northwind", name: "Northwind Retail" },
    { id: "contoso", name: "Contoso", enabled: false },
  ],
};

describe("embed tenant sync", () => {
  it("upserts the list into the credential's project", async () => {
    const { response, store } = await sync(TENANTS);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ created: 1, updated: 1 });
    expect(store).toHaveBeenCalledWith(
      "proj-1",
      [
        // No `enabled`: an existing tenant keeps its state.
        { id: "northwind", name: "Northwind Retail" },
        { id: "contoso", name: "Contoso", enabled: false },
      ],
      // The key that synced, so ending a disabled tenant's sign-ins is audited as its act.
      { type: "api_key", credentialId: "cred-1", userId: null },
    );
  });

  it("lets a bound credential register only the tenants it may serve", async () => {
    const bound = credential({ tenantAuthority: { kind: "bound", tenants: ["northwind"] } });
    const { response, store } = await sync(TENANTS, bound);
    expect(response.status).toBe(403);
    expect(store).not.toHaveBeenCalled();
    expect((await sync({ tenants: [TENANTS.tenants[0]] }, bound)).response.status).toBe(200);
  });

  it("shares the credential's rate limit", async () => {
    const full = {
      acquire: vi.fn(async () => ({ allowed: false as const, retryAfterSeconds: 2 })),
    };
    const { response, store } = await sync(TENANTS, credential(), full);
    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBe("2");
    expect(store).not.toHaveBeenCalled();
    expect(full.acquire).toHaveBeenCalledWith({
      projectId: "proj-1",
      identity: "credential:proj-1:cred-1",
    });
  });

  it("refuses OAuth grants and missing credentials", async () => {
    expect((await sync(TENANTS, credential({ kind: "oauth" }))).response.status).toBe(403);
    expect((await sync(TENANTS, null)).response.status).toBe(401);
  });

  it.each([
    ["not JSON", "{"],
    ["no tenants", { tenants: [] }],
    ["a duplicate", { tenants: [TENANTS.tenants[0], TENANTS.tenants[0]] }],
    ["a malformed id", { tenants: [{ id: "a/b", name: "x" }] }],
    ["an unknown field", { tenants: [{ id: "a", name: "x", plan: "pro" }] }],
  ])("refuses %s", async (_, body) => {
    const { response, store } = await sync(body);
    expect(response.status).toBe(400);
    expect(store).not.toHaveBeenCalled();
  });
});

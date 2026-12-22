import { describe, expect, it, vi } from "vitest";
import { projectProtocolTarget } from "@/lib/projects/protocol-target";

vi.mock("@/lib/gateway-credentials/store", () => ({
  authenticateGatewayCredential: vi.fn(),
  readLiveServerCredential: vi.fn(),
}));
vi.mock("@/lib/embed-access/store", () => ({
  findEmbedPermissionSetByName: vi.fn(),
  isEmbedTenantEnabled: vi.fn(),
}));
import type { AuthenticatedGatewayCredential } from "@/lib/gateway-credentials/store";
import { handleEmbedTokenRequest } from "./mint-handler";
import type { EmbedSigningKeys } from "@/lib/config/embed-signing-keys";
import { verifyEmbedToken } from "./token";

vi.mock("@/lib/config/server-environment", () => ({
  serverEnvironment: () => {
    throw new Error("tests pass keys explicitly");
  },
}));

const NOW = new Date("2026-10-17T12:00:00Z");
const TARGET = projectProtocolTarget("acme-analytics");
const SERVER_KEY = `hqgw_v1_${"a".repeat(43)}`;
const KEYS: EmbedSigningKeys = {
  currentKeyId: "k1",
  keys: new Map([["k1", new Uint8Array(32).fill(1)]]),
};

function credential(
  overrides: Partial<AuthenticatedGatewayCredential> = {},
): AuthenticatedGatewayCredential {
  return {
    credentialId: "4c1f8a52-8f1e-4c4f-9a83-0d7c5f0b9e11",
    projectId: "proj-1",
    kind: "server",
    roles: [],
    scopes: [],
    tenantAuthority: { kind: "bound", tenants: ["northwind", "globex"] },
    ...overrides,
  };
}

function request(body: unknown, { method = "POST", key = SERVER_KEY } = {}) {
  return new Request("https://acme.hypequery.app/embed/tokens", {
    method,
    headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
    ...(method === "POST" ? { body: typeof body === "string" ? body : JSON.stringify(body) } : {}),
  });
}

const PERMISSION_SET_ID = "7d0c2c1e-3b8a-4f6e-9a51-2c4d6e8f0a1b";

function mint(
  body: unknown,
  {
    found = credential(),
    keys = KEYS as EmbedSigningKeys | null,
    method = "POST",
    tenantEnabled = true,
    permissionSet = { id: PERMISSION_SET_ID } as { id: string } | null,
    registerTenant = vi.fn(async () => undefined),
  } = {},
) {
  const withSet =
    body && typeof body === "object" && !("permissionSet" in body)
      ? { permissionSet: "shipper", ...body }
      : body;
  return handleEmbedTokenRequest(request(withSet, { method }), TARGET, {
    keys,
    authenticate: vi.fn(async () => found) as never,
    isTenantEnabled: vi.fn(async () => tenantEnabled),
    registerTenant,
    findPermissionSet: vi.fn(async () => permissionSet) as never,
    now: NOW,
  });
}

describe("embed token minting", () => {
  it("mints a short-lived token for a tenant the credential may serve", async () => {
    const response = await mint({
      subject: "user-17",
      tenantId: "northwind",
      constraints: [{ filter: "account_id", operator: "eq", value: 42 }],
      ttlSeconds: 300,
    });

    expect(response.status).toBe(201);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const body = await response.json();
    expect(body).toMatchObject({
      tokenType: "Bearer",
      expiresIn: 300,
      expiresAt: "2026-10-17T12:05:00.000Z",
    });
    expect(await verifyEmbedToken(body.token, TARGET, KEYS, NOW)).toMatchObject({
      subject: "user-17",
      tenantId: "northwind",
      permissionSetId: PERMISSION_SET_ID,
      constraints: [{ filter: "account_id", operator: "eq", value: 42 }],
    });
  });

  it("defaults to the credential's only tenant and a ten-minute lifetime", async () => {
    const response = await mint(
      { subject: "user-17" },
      { found: credential({ tenantAuthority: { kind: "bound", tenants: ["northwind"] } }) },
    );
    const body = await response.json();
    expect(body.expiresIn).toBe(600);
    expect((await verifyEmbedToken(body.token, TARGET, KEYS, NOW))?.tenantId).toBe("northwind");
  });

  it("refuses a tenant that isn't registered and enabled for embedding", async () => {
    const response = await mint(
      { subject: "user-17", tenantId: "northwind" },
      { tenantEnabled: false },
    );
    expect(response.status).toBe(403);
    expect((await response.json()).error.code).toBe("HQ_CLOUD_EMBED_TENANT_UNKNOWN");
  });

  it("requires a permission set that exists in the credential's project", async () => {
    const unknown = await mint(
      { subject: "user-17", tenantId: "northwind" },
      { permissionSet: null },
    );
    expect(unknown.status).toBe(400);
    expect((await unknown.json()).error.code).toBe("HQ_CLOUD_EMBED_PERMISSION_SET_UNKNOWN");
    const missing = await mint({
      subject: "user-17",
      tenantId: "northwind",
      permissionSet: undefined,
    });
    expect(missing.status).toBe(400);
  });

  it("registers a new tenant only for an otherwise valid request, and never a known one", async () => {
    const registerTenant = vi.fn(async () => undefined);
    await mint(
      { subject: "user-17", tenantId: "northwind" },
      { permissionSet: null, registerTenant },
    );
    expect(registerTenant).not.toHaveBeenCalled();
    await mint({ subject: "user-17", tenantId: "northwind" }, { registerTenant });
    expect(registerTenant).not.toHaveBeenCalled();
    await mint(
      { subject: "user-17", tenantId: "northwind" },
      { tenantEnabled: false, registerTenant },
    );
    expect(registerTenant).toHaveBeenCalledWith(expect.any(String), "northwind", PERMISSION_SET_ID);
  });

  it("refuses a tenant the credential may not serve", async () => {
    const response = await mint({ subject: "user-17", tenantId: "initech" });
    expect(response.status).toBe(403);
  });

  it("requires a tenant whenever the credential can't pick one", async () => {
    expect((await mint({ subject: "user-17" })).status).toBe(400);
    const trusted = credential({ tenantAuthority: { kind: "trusted-server" } });
    expect((await mint({ subject: "user-17" }, { found: trusted })).status).toBe(400);
    expect(
      (await mint({ subject: "user-17", tenantId: "anyone" }, { found: trusted })).status,
    ).toBe(201);
  });

  it("refuses OAuth grants: only the customer's backend mints for its end users", async () => {
    const response = await mint(
      { subject: "user-17", tenantId: "northwind" },
      { found: credential({ kind: "oauth" }) },
    );
    expect(response.status).toBe(403);
  });

  it("refuses without a valid server credential", async () => {
    const response = await mint({ subject: "user-17" }, { found: null as never });
    expect(response.status).toBe(401);
    expect(response.headers.get("www-authenticate")).toBe("Bearer");
  });

  it.each([
    ["not JSON", "{"],
    ["an unknown field", { subject: "user-17", tenantId: "northwind", roles: ["admin"] }],
    ["a subject with spaces", { subject: "user 17", tenantId: "northwind" }],
    ["too long a lifetime", { subject: "user-17", tenantId: "northwind", ttlSeconds: 3_600 }],
    [
      "an unsupported constraint",
      {
        subject: "user-17",
        tenantId: "northwind",
        constraints: [{ filter: "x", operator: "like", value: "%" }],
      },
    ],
  ])("refuses %s", async (_, body) => {
    expect((await mint(body)).status).toBe(400);
  });

  it("refuses constraints too large to fit in a token the gateway accepts", async () => {
    const response = await mint({
      subject: "user-17",
      tenantId: "northwind",
      constraints: [
        {
          filter: "account_id",
          operator: "in",
          value: Array.from({ length: 100 }, (_, i) => `${i}`.padStart(36, "0")),
        },
      ],
    });
    expect(response.status).toBe(400);
    expect((await response.json()).error.code).toBe("HQ_CLOUD_EMBED_TOKEN_TOO_LARGE");
  });

  it("refuses an oversized chunked body", async () => {
    const big = new Request("https://acme.hypequery.app/embed/tokens", {
      method: "POST",
      headers: { authorization: `Bearer ${SERVER_KEY}` },
      body: new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode("x".repeat(20 * 1024)));
          controller.close();
        },
      }),
      duplex: "half",
    } as RequestInit);
    const response = await handleEmbedTokenRequest(big, TARGET, {
      keys: KEYS,
      authenticate: vi.fn(async () => credential()) as never,
      now: NOW,
    });
    expect(response.status).toBe(413);
  });

  it("says so when embedding isn't configured", async () => {
    const response = await mint({ subject: "user-17", tenantId: "northwind" }, { keys: null });
    expect(response.status).toBe(503);
  });

  it("accepts POST only", async () => {
    const response = await mint(undefined, { method: "GET" });
    expect(response.status).toBe(405);
    expect(response.headers.get("allow")).toBe("POST");
  });
});

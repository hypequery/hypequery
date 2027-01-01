import { describe, expect, it } from "vitest";
import type { ApiCredential } from "@/components/credentials/keys-model";
import { accessSummary, anyCustomerKeys, connectionsByCustomer } from "./customer-access-model";

const NOW = Date.parse("2026-11-20T12:00:00.000Z");
const credential = (overrides: Partial<ApiCredential>): ApiCredential => ({
  id: "k",
  label: "Key",
  kind: "server",
  roles: [],
  scopes: [],
  tenantAuthority: { kind: "bound", tenants: ["acme"] },
  tokenPrefix: "hq_…",
  createdAt: "2026-11-01T00:00:00.000Z",
  expiresAt: null,
  lastUsedAt: null,
  revokedAt: null,
  ...overrides,
});
const grant = (tenantKey: string) => ({
  id: tenantKey,
  tenantKey,
  tenantName: null,
  subject: "u",
  subjectLabel: null,
  permissionSet: "viewer",
  clientName: "Claude",
  authenticatedAt: "2026-11-01T00:00:00.000Z",
  lastUsedAt: null,
});

describe("customer access summary", () => {
  it("counts each customer's MCP users and active keys bound to it", () => {
    const connections = connectionsByCustomer(
      ["acme", "globex"],
      [grant("acme"), grant("acme"), grant("globex")],
      [
        credential({ id: "1" }),
        credential({ id: "2", revokedAt: "2026-11-02T00:00:00.000Z" }),
        credential({ id: "3", expiresAt: "2026-11-19T00:00:00.000Z" }),
        credential({ id: "4", kind: "oauth" }),
        credential({ id: "5", tenantAuthority: { kind: "bound", tenants: ["acme", "globex"] } }),
        credential({ id: "6", tenantAuthority: { kind: "trusted-server" } }),
      ],
      NOW,
    );
    expect(connections.get("acme")).toEqual({ mcpUsers: 2, apiKeys: 2, mcpConnections: 1 });
    expect(accessSummary(connections.get("acme"))).toBe(
      "2 MCP users · 2 API keys · 1 MCP connection",
    );
    expect(accessSummary(connections.get("globex"))).toBe("1 MCP user · 1 API key");
  });

  it("says nothing connects only when both lists were read", () => {
    expect(accessSummary({ mcpUsers: 0, apiKeys: 0, mcpConnections: 0 })).toBe(
      "No MCP users or keys",
    );
    expect(accessSummary({ mcpUsers: null, apiKeys: 0, mcpConnections: 0 })).toBe("—");
    expect(accessSummary({ mcpUsers: 2, apiKeys: null, mcpConnections: 0 })).toBe("2 MCP users");
  });

  it("finds the active keys that act for any customer", () => {
    expect(
      anyCustomerKeys(
        [
          credential({ id: "a", tenantAuthority: { kind: "trusted-server" } }),
          credential({
            id: "b",
            tenantAuthority: { kind: "trusted-server" },
            revokedAt: "2026-11-02T00:00:00.000Z",
          }),
          credential({ id: "c" }),
        ],
        NOW,
      ).map((key) => key.id),
    ).toEqual(["a"]);
  });
});

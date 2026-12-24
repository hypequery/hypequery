import { describe, expect, it } from "vitest";
import {
  apiKeyAccess,
  apiKeyRow,
  daysUntilExpiry,
  filterKeys,
  keyStatus,
  signingKeyRow,
  type KeyRow,
} from "./keys-model";

const NOW = Date.parse("2026-11-20T12:00:00Z");
const day = 86_400_000;

function row(overrides: Partial<KeyRow>): KeyRow {
  return {
    id: overrides.name ?? "id",
    type: "api",
    name: "key",
    hint: "hqgw_v1_abc…",
    access: "Any customer",
    createdAt: "2026-11-01T00:00:00Z",
    expiresAt: new Date(NOW + 60 * day).toISOString(),
    lastUsedAt: null,
    revokedAt: null,
    ...overrides,
  };
}

describe("apiKeyAccess", () => {
  it("says who the key serves, whether it opens MCP, and its claims", () => {
    expect(
      apiKeyAccess({
        roles: ["finance"],
        scopes: ["mcp:invoke", "orders:read"],
        tenantAuthority: { kind: "trusted-server" },
      }),
    ).toBe("Any customer · MCP · roles: finance · scopes: orders:read");
    expect(
      apiKeyAccess({
        roles: [],
        scopes: [],
        tenantAuthority: { kind: "bound", tenants: ["acme"] },
      }),
    ).toBe("Customer acme");
  });
});

describe("rows", () => {
  it("shows an OAuth grant as an MCP connection and a signing key by its id", () => {
    expect(
      apiKeyRow({
        id: "g1",
        label: "Claude",
        kind: "oauth",
        roles: [],
        scopes: ["mcp:invoke"],
        tenantAuthority: { kind: "bound", tenants: ["acme", "globex"] },
        tokenPrefix: "OAuth connection",
        createdAt: "2026-11-01T00:00:00Z",
        expiresAt: null,
        lastUsedAt: null,
        revokedAt: null,
      }),
    ).toMatchObject({ type: "mcp", access: "2 customers · MCP" });
    expect(
      signingKeyRow({
        id: "s1",
        kid: "k_123",
        label: "Prod",
        createdAt: "2026-11-01",
        revokedAt: null,
      }),
    ).toMatchObject({ type: "signing", hint: "k_123", expiresAt: null });
  });
});

describe("status and expiry", () => {
  it("tells active, expired and revoked apart", () => {
    expect(keyStatus(row({}), NOW)).toBe("active");
    expect(keyStatus(row({ expiresAt: new Date(NOW - day).toISOString() }), NOW)).toBe("expired");
    expect(keyStatus(row({ revokedAt: "2026-11-10T00:00:00Z" }), NOW)).toBe("revoked");
  });

  it("warns only for active keys within two weeks of expiry", () => {
    expect(daysUntilExpiry(row({ expiresAt: new Date(NOW + 5 * day).toISOString() }), NOW)).toBe(5);
    expect(daysUntilExpiry(row({}), NOW)).toBeNull();
    expect(
      daysUntilExpiry(
        row({ expiresAt: new Date(NOW + 5 * day).toISOString(), revokedAt: "2026-11-19" }),
        NOW,
      ),
    ).toBeNull();
  });
});

describe("filterKeys", () => {
  const rows = [
    row({ name: "Prod backend", createdAt: "2026-11-02T00:00:00Z" }),
    row({ name: "CI", type: "deploy", hint: "hqdp_x…", createdAt: "2026-11-03T00:00:00Z" }),
    row({ name: "Old", revokedAt: "2026-11-05T00:00:00Z" }),
  ];

  it("shows active keys by default, newest first", () => {
    expect(
      filterKeys(rows, { query: "", type: "all", status: "active" }, NOW).map((item) => item.name),
    ).toEqual(["CI", "Prod backend"]);
  });

  it("filters by type and searches names and prefixes", () => {
    expect(
      filterKeys(rows, { query: "", type: "deploy", status: "all" }, NOW).map((item) => item.name),
    ).toEqual(["CI"]);
    expect(
      filterKeys(rows, { query: "hqdp", type: "all", status: "all" }, NOW).map((item) => item.name),
    ).toEqual(["CI"]);
    expect(filterKeys(rows, { query: "", type: "all", status: "all" }, NOW).at(-1)?.name).toBe(
      "Old",
    );
  });
});

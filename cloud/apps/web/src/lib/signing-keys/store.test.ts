import type { SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  reads: [] as unknown[][],
  batches: [] as unknown[][],
  createGatewayCredential: vi.fn(),
  revokeCredentialWrites: vi.fn(),
}));

vi.mock("@/db", () => {
  // Each read resolves to the next queued result, with or without `.limit()`.
  const read = () => {
    const rows = Promise.resolve(mocks.reads.shift() ?? []);
    return Object.assign(rows, { limit: () => rows });
  };
  return {
    databaseDriver: "node-postgres",
    db: { select: () => ({ from: () => ({ where: read }) }) },
  };
});
vi.mock("@/lib/audit/store", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/audit/store")>()),
  atomically: vi.fn(async (build: (executor: unknown) => readonly unknown[]) => {
    const writes = build({ execute: (statement: unknown) => statement });
    mocks.batches.push([...writes]);
    return writes[0];
  }),
}));
vi.mock("@/lib/gateway-credentials/store", () => ({
  createGatewayCredential: mocks.createGatewayCredential,
  revokeCredentialWrites: mocks.revokeCredentialWrites,
}));

import { createSigningKey, MAX_ACTIVE_SIGNING_KEYS } from "./store";

const input = {
  projectId: "proj-1",
  label: "Production",
  roles: ["analyst"],
  scopes: [],
  actorUserId: "user-1",
};
const text = (statement: unknown) =>
  new PgDialect().sqlToQuery(statement as SQL).sql.replace(/\s+/g, " ");

beforeEach(() => {
  mocks.reads.length = 0;
  mocks.batches.length = 0;
  mocks.createGatewayCredential.mockReset().mockResolvedValue({ id: "cred-1" });
  mocks.revokeCredentialWrites.mockReset().mockReturnValue(["revoke cred-1"]);
});

describe("creating a signing key", () => {
  it("answers the limit early, before creating a credential", async () => {
    mocks.reads.push([{ value: MAX_ACTIVE_SIGNING_KEYS }]);
    expect(await createSigningKey(input)).toBe("limit");
    expect(mocks.createGatewayCredential).not.toHaveBeenCalled();
    expect(mocks.batches).toHaveLength(0);
  });

  it("locks the project, then inserts and audits only under the cap, in one batch", async () => {
    const row = { id: "key-1", kid: "hqsk_x", label: "Production", revokedAt: null };
    mocks.reads.push(
      [{ value: MAX_ACTIVE_SIGNING_KEYS - 1 }],
      [{ protocolName: "acme", endpointSlug: "acme" }],
      [row],
    );
    const created = await createSigningKey(input);
    expect(created).toMatchObject({ key: row, privateJwk: { kty: "OKP", crv: "Ed25519" } });

    expect(mocks.batches).toHaveLength(1);
    const [lock, insert, audit] = mocks.batches[0]!.map(text);
    expect(lock).toContain("FROM project WHERE id = $1 FOR NO KEY UPDATE");
    expect(insert).toContain("INSERT INTO project_signing_key");
    expect(insert).toMatch(/WHERE \( SELECT count\(\*\) FROM project_signing_key k .* \) < \$\d+/);
    expect(insert).toContain("k.revoked_at IS NULL");
    expect(audit).toContain("INSERT INTO audit_event");
    expect(audit).toContain("EXISTS (SELECT 1 FROM project_signing_key k WHERE k.id =");
    expect(mocks.revokeCredentialWrites).not.toHaveBeenCalled();
  });

  it("reports the limit and revokes its credential when it loses the last slot", async () => {
    // The early count saw room, but the conditional insert wrote nothing.
    mocks.reads.push(
      [{ value: MAX_ACTIVE_SIGNING_KEYS - 1 }],
      [{ protocolName: "acme", endpointSlug: "acme" }],
      [],
    );
    expect(await createSigningKey(input)).toBe("limit");
    expect(mocks.revokeCredentialWrites).toHaveBeenCalledWith(
      expect.anything(),
      "proj-1",
      "cred-1",
      expect.objectContaining({ managed: true }),
    );
    expect(mocks.batches.at(-1)).toEqual(["revoke cred-1"]);
  });
});

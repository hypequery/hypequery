import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  /** Rows each table's `update … returning` and `select … where` resolve to. */
  updated: new Map<unknown, unknown[]>(),
  selected: new Map<unknown, unknown[]>(),
  updates: [] as { table: unknown; set: Record<string, unknown> }[],
  executed: 0,
  failOn: null as unknown,
  revokeMcpOAuthGrant: vi.fn(),
  revokeDeploymentCredential: vi.fn(),
}));

vi.mock("@/db", () => ({
  db: {
    update: (table: unknown) => ({
      set: (set: Record<string, unknown>) => ({
        where: () => ({
          returning: async () => {
            if (mocks.failOn === table) throw new Error("database down");
            mocks.updates.push({ table, set });
            return mocks.updated.get(table) ?? [];
          },
        }),
      }),
    }),
    select: () => ({
      from: (table: unknown) => ({
        where: () => Promise.resolve(mocks.selected.get(table) ?? []),
      }),
    }),
    execute: async () => {
      mocks.executed += 1;
    },
  },
}));
vi.mock("@/lib/audit/store", async () => {
  const { db } = await import("@/db");
  return {
    auditEventValues: (input: {
      actor: { type: string; userId?: string };
      action: string;
      createdAt: Date;
    }) => ({
      actorType: input.actor.type,
      actorUserId: input.actor.userId ?? null,
      actorCredentialId: null,
      action: input.action,
      targetType: "management_token",
      metadata: {},
      createdAt: input.createdAt,
    }),
    atomically: async (build: (executor: unknown) => PromiseLike<unknown>[]) => {
      const [change, ...rest] = build(db);
      const result = await change;
      for (const write of rest) await write;
      return result;
    },
  };
});
vi.mock("@/lib/mcp-oauth/provider-grants", () => ({
  revokeMcpOAuthGrant: mocks.revokeMcpOAuthGrant,
}));
vi.mock("@/lib/deployment-credentials/store", () => ({
  revokeDeploymentCredential: mocks.revokeDeploymentCredential,
}));

import {
  cliAuthorizationCodes,
  cliDeviceAuthorization,
  connectorGrant,
  deploymentCredentials,
  managementToken,
  mcpOAuthGrant,
} from "@/db/schema";
import { userActor } from "@/lib/audit/events";
import { revokeMemberCredentials } from "./member-credentials";

const actor = userActor("admin-1");
const now = new Date("2026-11-13T12:00:00.000Z");
const input = { organizationId: "org-1", userId: "user-2", actor, now };

describe("revokeMemberCredentials", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.updated.clear();
    mocks.selected.clear();
    mocks.updates = [];
    mocks.executed = 0;
    mocks.failOn = null;
  });

  it("revokes every kind the member holds as themselves, audited as whoever ended the membership", async () => {
    mocks.updated.set(managementToken, [{ id: "token-1" }, { id: "token-2" }]);
    mocks.updated.set(connectorGrant, [{ id: "grant-1" }]);
    mocks.updated.set(cliDeviceAuthorization, [{ id: "device-1" }]);
    mocks.updated.set(cliAuthorizationCodes, [{ id: "code-1" }]);
    mocks.selected.set(mcpOAuthGrant, [{ id: "mcp-1", projectId: "project-1" }]);
    mocks.selected.set(deploymentCredentials, [{ id: "cli-1", projectId: "project-2" }]);

    expect(await revokeMemberCredentials(input)).toEqual({
      managementTokens: 2,
      connectorGrants: 1,
      mcpGrants: 1,
      cliSignIns: 1,
      deviceSignIns: 1,
      cliCodes: 1,
    });

    const set = (table: unknown) => mocks.updates.find((update) => update.table === table)?.set;
    expect(set(managementToken)).toEqual({ revokedAt: now });
    expect(set(connectorGrant)).toEqual({ revokedAt: now, updatedAt: now });
    expect(set(cliDeviceAuthorization)).toEqual({ status: "denied" });
    expect(set(cliAuthorizationCodes)).toEqual({ consumedAt: now });
    // The management tokens' audit events, in the same batch as their revocation.
    expect(mocks.executed).toBe(1);
    expect(mocks.revokeMcpOAuthGrant).toHaveBeenCalledWith("project-1", "mcp-1", actor);
    expect(mocks.revokeDeploymentCredential).toHaveBeenCalledWith("project-2", "cli-1", {
      now,
      actor,
    });
  });

  it("is a no-op for a member who holds nothing", async () => {
    expect(await revokeMemberCredentials(input)).toEqual({
      managementTokens: 0,
      connectorGrants: 0,
      mcpGrants: 0,
      cliSignIns: 0,
      deviceSignIns: 0,
      cliCodes: 0,
    });
    expect(mocks.revokeMcpOAuthGrant).not.toHaveBeenCalled();
    expect(mocks.revokeDeploymentCredential).not.toHaveBeenCalled();
  });

  it("never swallows a failed revocation", async () => {
    mocks.failOn = connectorGrant;
    await expect(revokeMemberCredentials(input)).rejects.toThrow("database down");

    mocks.failOn = null;
    mocks.selected.set(mcpOAuthGrant, [{ id: "mcp-1", projectId: "project-1" }]);
    mocks.revokeMcpOAuthGrant.mockRejectedValue(new Error("provider down"));
    await expect(revokeMemberCredentials(input)).rejects.toThrow("provider down");
  });
});

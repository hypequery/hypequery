import { createHash } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
  const state = {
    selected: [] as unknown[][],
    consumed: [] as unknown[][],
  };
  return {
    state,
    createDeploymentCredential: vi.fn(),
    revokeDeploymentCredential: vi.fn(async () => true),
    revokePriorCliDeploymentCredentials: vi.fn(async () => undefined),
    deleteWhere: vi.fn(async () => undefined),
    insertValues: vi.fn(async () => undefined),
    updateReturning: vi.fn(async () => state.consumed.shift() ?? []),
    update: vi.fn(),
  };
});

vi.mock("drizzle-orm", () => ({
  and: (...conditions: unknown[]) => ({ and: conditions }),
  eq: (...values: unknown[]) => ({ eq: values }),
  gt: (...values: unknown[]) => ({ gt: values }),
  isNotNull: (value: unknown) => ({ isNotNull: value }),
  isNull: (value: unknown) => ({ isNull: value }),
  lt: (...values: unknown[]) => ({ lt: values }),
  ne: (...values: unknown[]) => ({ ne: values }),
  or: (...conditions: unknown[]) => ({ or: conditions }),
}));
vi.mock("@/db", () => ({
  db: {
    delete: () => ({ where: mocks.deleteWhere }),
    insert: () => ({ values: mocks.insertValues }),
    select: () => ({
      from: () => ({
        where: () => {
          const rows = mocks.state.selected.shift() ?? [];
          return Object.assign(Promise.resolve(rows), { limit: async () => rows });
        },
        innerJoin: () => ({
          where: () => ({
            limit: async () => mocks.state.selected.shift() ?? [],
          }),
        }),
      }),
    }),
    update: (...args: unknown[]) => {
      mocks.update(...args);
      return {
        set: () => ({
          where: () => ({ returning: mocks.updateReturning }),
        }),
      };
    },
  },
}));
vi.mock("@/db/schema", () => ({
  cliAuthorizationCodes: {
    id: "id",
    projectId: "projectId",
    userId: "userId",
    hashedCode: "hashedCode",
    codeChallenge: "codeChallenge",
    redirectUri: "redirectUri",
    expiresAt: "expiresAt",
    consumedAt: "consumedAt",
  },
  cliAuthorizationRequests: {
    id: "requestId",
    redirectUri: "requestRedirectUri",
    codeChallenge: "requestCodeChallenge",
    state: "requestState",
    branch: "requestBranch",
    expiresAt: "requestExpiresAt",
  },
  deploymentCredentials: {
    id: "credentialId",
    projectId: "credentialProjectId",
    createdByUserId: "createdByUserId",
    kind: "kind",
    revokedAt: "revokedAt",
  },
  projects: {
    id: "projectId",
    protocolName: "projectProtocolName",
  },
}));
vi.mock("@/lib/deployment-credentials/store", () => ({
  createDeploymentCredential: mocks.createDeploymentCredential,
  revokeDeploymentCredential: mocks.revokeDeploymentCredential,
  revokePriorCliDeploymentCredentials: mocks.revokePriorCliDeploymentCredentials,
}));

import {
  createCliAuthorizationCode,
  createCliAuthorizationRequest,
  exchangeCliAuthorizationCode,
  readCliAuthorizationCode,
  readCliAuthorizationRequest,
  revokePriorCliDeployCredentials,
} from "./store";

const verifier = "v".repeat(43);
const challenge = createHash("sha256").update(verifier).digest("base64url");
const match = {
  id: "authorization-id",
  projectId: "project-id",
  userId: "user-id",
  codeChallenge: challenge,
  managementToken: false,
  organizationId: "organization-id",
  projectSlug: "analytics",
  project: "hypequery:analytics",
};
const code = `hqac_v1_${"a".repeat(43)}`;

describe("CLI authorization code store", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.state.selected = [];
    mocks.state.consumed = [];
    mocks.createDeploymentCredential.mockResolvedValue({ token: "issued" });
  });

  it("reaps consumed and expired codes whenever a new flow starts", async () => {
    await createCliAuthorizationCode({
      projectId: "project-id",
      userId: "user-id",
      codeChallenge: challenge,
      redirectUri: "http://127.0.0.1:49152/callback",
      now: new Date("2026-07-27T12:00:00.000Z"),
    });

    expect(mocks.deleteWhere).toHaveBeenCalledOnce();
    expect(mocks.insertValues).toHaveBeenCalledWith(
      expect.objectContaining({
        projectId: "project-id",
        userId: "user-id",
      }),
    );
  });

  const presented = {
    code,
    codeVerifier: verifier,
    redirectUri: "http://127.0.0.1:49152/callback",
  };
  const readCode = {
    id: match.id,
    projectId: match.projectId,
    userId: match.userId,
    organizationId: match.organizationId,
    projectSlug: match.projectSlug,
    project: match.project,
  };

  it("reads a code without spending it", async () => {
    mocks.state.selected = [[match]];

    await expect(readCliAuthorizationCode(presented)).resolves.toEqual(readCode);
    expect(mocks.update).not.toHaveBeenCalled();
    expect(mocks.createDeploymentCredential).not.toHaveBeenCalled();
  });

  it("consumes a code once, minting a credential without touching the prior one", async () => {
    mocks.state.consumed = [[{ id: match.id }]];

    await expect(exchangeCliAuthorizationCode(readCode)).resolves.toEqual({
      token: "issued",
      userId: "user-id",
      organizationId: "organization-id",
      approvedProject: { id: "project-id", slug: "analytics" },
      target: {
        project: "hypequery:analytics",
        environment: "production",
      },
    });
    await expect(exchangeCliAuthorizationCode(readCode)).resolves.toBeNull();

    expect(mocks.createDeploymentCredential).toHaveBeenCalledOnce();
    expect(mocks.createDeploymentCredential).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "cli",
        ttlMs: 12 * 60 * 60 * 1_000,
        scope: "deploy:submit deploy:read-source",
      }),
    );
    expect(mocks.revokeDeploymentCredential).not.toHaveBeenCalled();
  });

  it("revokes the user's earlier CLI credentials, keeping the new one", async () => {
    await revokePriorCliDeployCredentials({
      projectId: "project-id",
      userId: "user-id",
      keepCredentialId: "new-id",
    });

    expect(mocks.revokePriorCliDeploymentCredentials).toHaveBeenCalledWith({
      projectId: "project-id",
      userId: "user-id",
      keepCredentialId: "new-id",
    });
  });

  it("refuses a management token the approval didn't cover", async () => {
    mocks.state.selected = [[match]];

    await expect(
      readCliAuthorizationCode({ ...presented, managementToken: true }),
    ).resolves.toEqual({ refused: "management_token_not_approved" });
  });

  it("reads a code for a management token when the approval covered it", async () => {
    mocks.state.selected = [[{ ...match, managementToken: true }]];

    await expect(
      readCliAuthorizationCode({ ...presented, managementToken: true }),
    ).resolves.toEqual(readCode);
  });

  it("records on the code whether the approval covered a management token", async () => {
    await createCliAuthorizationCode({
      projectId: "project-id",
      userId: "user-id",
      codeChallenge: challenge,
      redirectUri: "http://127.0.0.1:49152/callback",
      managementToken: true,
    });
    expect(mocks.insertValues).toHaveBeenLastCalledWith(
      expect.objectContaining({ managementToken: true }),
    );

    await createCliAuthorizationCode({
      projectId: "project-id",
      userId: "user-id",
      codeChallenge: challenge,
      redirectUri: "http://127.0.0.1:49152/callback",
    });
    expect(mocks.insertValues).toHaveBeenLastCalledWith(
      expect.objectContaining({ managementToken: false }),
    );
  });

  it("refuses a code when the verifier is wrong", async () => {
    mocks.state.selected = [[match]];

    await expect(
      readCliAuthorizationCode({ ...presented, codeVerifier: "x".repeat(43) }),
    ).resolves.toBeNull();

    expect(mocks.update).not.toHaveBeenCalled();
    expect(mocks.createDeploymentCredential).not.toHaveBeenCalled();
  });

  it("parks a request under a handle safe to carry through sign-in", async () => {
    const id = await createCliAuthorizationRequest({
      redirectUri: "http://127.0.0.1:49152/callback",
      codeChallenge: challenge,
      state: "s".repeat(16),
    });

    expect(id).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(mocks.insertValues).toHaveBeenCalledWith(
      expect.objectContaining({
        id,
        redirectUri: "http://127.0.0.1:49152/callback",
        codeChallenge: challenge,
        branch: null,
        managementToken: false,
      }),
    );
  });

  it("resolves a parked request and refuses a malformed handle", async () => {
    const parked = {
      redirectUri: "http://127.0.0.1:49152/callback",
      codeChallenge: challenge,
      state: "s".repeat(16),
      branch: null,
    };
    mocks.state.selected = [[parked]];

    await expect(readCliAuthorizationRequest({ id: "a".repeat(43) })).resolves.toEqual(parked);
    // Rejected before it can reach the database.
    await expect(readCliAuthorizationRequest({ id: "../etc/passwd" })).resolves.toBeNull();
  });

  it("resolves to null when the parked request has expired", async () => {
    mocks.state.selected = [[]];

    await expect(readCliAuthorizationRequest({ id: "b".repeat(43) })).resolves.toBeNull();
  });
});

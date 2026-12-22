import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  calls: [] as string[],
  readCliAuthorizationCode: vi.fn(),
  exchangeCliAuthorizationCode: vi.fn(),
  revokePriorCliDeployCredentials: vi.fn(),
  revokeDeploymentCredentialToken: vi.fn(),
  checkManagementTokenRequest: vi.fn(),
  createManagementToken: vi.fn(),
  findProjectBySlug: vi.fn(),
  revokeManagementTokenByValue: vi.fn(),
  revokePriorCliManagementTokens: vi.fn(),
}));

vi.mock("@/lib/cli-auth/store", () => ({
  readCliAuthorizationCode: mocks.readCliAuthorizationCode,
  exchangeCliAuthorizationCode: async (...args: unknown[]) => {
    mocks.calls.push("exchange");
    return mocks.exchangeCliAuthorizationCode(...args);
  },
  revokePriorCliDeployCredentials: async (...args: unknown[]) => {
    mocks.calls.push("revoke-prior-deploy");
    return mocks.revokePriorCliDeployCredentials(...args);
  },
}));
vi.mock("@/lib/cli-auth/pkce", () => ({
  CLI_ACCESS_TOKEN_TTL_MS: 12 * 60 * 60 * 1_000,
  isCliAuthorizationCode: (value: string) => /^hqac_v1_[A-Za-z0-9_-]{43}$/.test(value),
  parseLoopbackRedirectUri: (value: string) =>
    value === "http://127.0.0.1:49152/callback" ? value : null,
}));
vi.mock("@/lib/secrets/pkce", () => ({
  isPkceVerifier: (value: string) => value.length === 43,
}));
vi.mock("@/lib/deployment-credentials/store", () => ({
  revokeDeploymentCredentialToken: mocks.revokeDeploymentCredentialToken,
}));

vi.mock("@/lib/management-tokens/store", async () => {
  class ManagementTokenRefusedError extends Error {}
  return {
    ManagementTokenRefusedError,
    checkManagementTokenRequest: mocks.checkManagementTokenRequest,
    createManagementToken: async (...args: unknown[]) => {
      mocks.calls.push("create-management");
      return mocks.createManagementToken(...args);
    },
    findProjectBySlug: mocks.findProjectBySlug,
    revokeManagementTokenByValue: mocks.revokeManagementTokenByValue,
    revokePriorCliManagementTokens: async (...args: unknown[]) => {
      mocks.calls.push("revoke-prior-management");
      return mocks.revokePriorCliManagementTokens(...args);
    },
  };
});

import { ManagementTokenRefusedError } from "@/lib/management-tokens/store";
import { DELETE, POST } from "./route";

const originalAuthUrl = process.env.BETTER_AUTH_URL;
const code = `hqac_v1_${"a".repeat(43)}`;

function tokenRequest(
  body: Record<string, unknown> = {
    grant_type: "authorization_code",
    code,
    code_verifier: "b".repeat(43),
    redirect_uri: "http://127.0.0.1:49152/callback",
  },
) {
  return new Request("https://attacker-controlled.example/api/cli/token", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("CLI token route", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.calls = [];
    process.env.BETTER_AUTH_URL = "https://cloud.hypequery.com";
    mocks.readCliAuthorizationCode.mockResolvedValue({
      id: "code-id",
      projectId: "project-a",
      userId: "user-id",
      organizationId: "organization-id",
      projectSlug: "analytics",
      project: "hypequery:analytics",
    });
    mocks.exchangeCliAuthorizationCode.mockResolvedValue({
      id: "credential-id",
      token: `hqdp_v1_${"c".repeat(43)}`,
      expiresAt: new Date("2026-07-28T00:00:00.000Z"),
      scope: "deploy:submit deploy:read-source",
      userId: "user-id",
      organizationId: "organization-id",
      approvedProject: { id: "project-a", slug: "analytics" },
      target: {
        project: "hypequery:analytics",
        environment: "production",
      },
    });
    mocks.checkManagementTokenRequest.mockResolvedValue({ role: "member", cap: null });
    mocks.createManagementToken.mockImplementation(async (input: Record<string, unknown>) => ({
      id: "token-id",
      token: `hqmt_v1_${"m".repeat(43)}`,
      tokenPrefix: "hqmt_v1_mmmmmmmm…",
      organizationId: input.organizationId,
      projectId: input.projectId,
      capabilities: input.capabilities,
      role: "member",
      expiresAt: new Date("2026-08-27T00:00:00.000Z"),
      createdAt: new Date("2026-07-28T00:00:00.000Z"),
    }));
  });

  afterEach(() => {
    if (originalAuthUrl === undefined) delete process.env.BETTER_AUTH_URL;
    else process.env.BETTER_AUTH_URL = originalAuthUrl;
  });

  it("returns only the configured canonical deployment endpoint", async () => {
    const response = await POST(tokenRequest());

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      deployment_endpoint: "https://cloud.hypequery.com/v1/deployments/submissions",
      scope: "deploy:submit deploy:read-source",
      deployment_target: {
        project: "hypequery:analytics",
        environment: "production",
      },
    });
  });

  it("returns invalid_grant for an expired, replayed, or mismatched code", async () => {
    mocks.readCliAuthorizationCode.mockResolvedValue(null);
    const response = await POST(tokenRequest());

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual({
      error: "invalid_grant",
    });
    expect(mocks.exchangeCliAuthorizationCode).not.toHaveBeenCalled();
  });

  it("returns invalid_grant when a concurrent exchange claimed the code first", async () => {
    mocks.exchangeCliAuthorizationCode.mockResolvedValue(null);
    const response = await POST(tokenRequest());

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual({ error: "invalid_grant" });
    expect(mocks.revokePriorCliDeployCredentials).not.toHaveBeenCalled();
  });

  it("replaces the last sign-in's deploy credential only after minting the new one", async () => {
    await POST(tokenRequest());

    expect(mocks.calls).toEqual(["exchange", "revoke-prior-deploy"]);
    expect(mocks.revokePriorCliDeployCredentials).toHaveBeenCalledWith({
      projectId: "project-a",
      userId: "user-id",
      keepCredentialId: "credential-id",
    });
  });

  it("rejects a malformed verifier before accessing the store", async () => {
    const response = await POST(
      tokenRequest({
        grant_type: "authorization_code",
        code,
        code_verifier: "short",
        redirect_uri: "http://127.0.0.1:49152/callback",
      }),
    );

    expect(response.status).toBe(400);
    expect(mocks.readCliAuthorizationCode).not.toHaveBeenCalled();
  });

  it("revokes the presented CLI credential without revealing whether it existed", async () => {
    const token = `hqdp_v1_${"d".repeat(43)}`;
    const response = await DELETE(
      new Request("https://cloud.hypequery.com/api/cli/token", {
        method: "DELETE",
        headers: { Authorization: `Bearer ${token}` },
      }),
    );

    expect(response.status).toBe(204);
    expect(mocks.revokeDeploymentCredentialToken).toHaveBeenCalledWith(token);
  });

  describe("management tokens", () => {
    const body = (extra: Record<string, unknown>) =>
      tokenRequest({
        grant_type: "authorization_code",
        code,
        code_verifier: "b".repeat(43),
        redirect_uri: "http://127.0.0.1:49152/callback",
        ...extra,
      });

    it("issues none unless the CLI asks, so an older CLI gets the same response as before", async () => {
      const response = await POST(tokenRequest());

      expect(mocks.createManagementToken).not.toHaveBeenCalled();
      expect(Object.keys(await response.json())).not.toContain("management_token");
    });

    it("refuses a management token the member's approval didn't cover, minting nothing", async () => {
      mocks.readCliAuthorizationCode.mockResolvedValue({
        refused: "management_token_not_approved",
      });

      const response = await POST(body({ management_token: true }));

      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ error: "invalid_scope" });
      expect(mocks.readCliAuthorizationCode).toHaveBeenCalledWith(
        expect.objectContaining({ managementToken: true }),
      );
      expect(mocks.exchangeCliAuthorizationCode).not.toHaveBeenCalled();
      expect(mocks.createManagementToken).not.toHaveBeenCalled();
      expect(mocks.revokeDeploymentCredentialToken).not.toHaveBeenCalled();
    });

    it("issues an organisation token naming the approved project, beside the deploy credential", async () => {
      const response = await POST(body({ management_token: true }));

      expect(response.status).toBe(200);
      expect(mocks.createManagementToken).toHaveBeenCalledWith({
        userId: "user-id",
        organizationId: "organization-id",
        projectId: null,
        label: "hypequery CLI sign-in",
        createdVia: "cli",
        capabilities: null,
      });
      // Signing in again replaces the last sign-in's token, as for hqdp_.
      expect(mocks.revokePriorCliManagementTokens).toHaveBeenCalledWith({
        organizationId: "organization-id",
        userId: "user-id",
        projectId: null,
        keepTokenId: "token-id",
      });
      // The new sign-in exists in full before it replaces the last one.
      expect(mocks.calls).toEqual([
        "exchange",
        "create-management",
        "revoke-prior-deploy",
        "revoke-prior-management",
      ]);
      await expect(response.json()).resolves.toMatchObject({
        access_token: `hqdp_v1_${"c".repeat(43)}`,
        management_token: `hqmt_v1_${"m".repeat(43)}`,
        management_token_expires_at: "2026-08-27T00:00:00.000Z",
        management_api: "https://cloud.hypequery.com/v1",
        organization_id: "organization-id",
        project: "analytics",
        project_limited: false,
        capabilities: [
          "workspace:view",
          "deployment:publish",
          // Also a ceiling: no management-token operation needs the chat.
          "chat:ask",
          "cli:authorize",
          // A ceiling only: no management-token query path asks for every customer (0022 §6).
          "data:all-customers",
          "logs:view-bodies",
          // A ceiling only: no management-token path compiles SQL (decision 0031).
          "query:view-sql",
          "embed:view",
          "feedback:create",
        ],
      });
    });

    it("limits the token to the project the CLI names, with a cap", async () => {
      mocks.findProjectBySlug.mockResolvedValue({ id: "project-b", slug: "billing" });

      const response = await POST(
        body({ management_token: true, project: "billing", capabilities: ["workspace:view"] }),
      );

      expect(mocks.findProjectBySlug).toHaveBeenCalledWith("organization-id", "billing");
      expect(mocks.createManagementToken).toHaveBeenCalledWith(
        expect.objectContaining({ projectId: "project-b", capabilities: ["workspace:view"] }),
      );
      await expect(response.json()).resolves.toMatchObject({
        project: "billing",
        project_limited: true,
        capabilities: ["workspace:view"],
      });
    });

    it("refuses a project outside the organisation before spending the code or the last sign-in", async () => {
      mocks.findProjectBySlug.mockResolvedValue(null);

      const response = await POST(body({ management_token: true, project: "elsewhere" }));

      expect(response.status).toBe(400);
      await expect(response.json()).resolves.toMatchObject({ error: "invalid_target" });
      expect(mocks.calls).toEqual([]);
    });

    it("refuses a cap above the member's role before spending the code or the last sign-in", async () => {
      mocks.checkManagementTokenRequest.mockRejectedValue(
        new ManagementTokenRefusedError('Your role doesn\'t have "credentials:manage".'),
      );

      const response = await POST(
        body({ management_token: true, capabilities: ["credentials:manage"] }),
      );

      expect(response.status).toBe(400);
      await expect(response.json()).resolves.toMatchObject({ error: "invalid_scope" });
      expect(mocks.checkManagementTokenRequest).toHaveBeenCalledWith({
        userId: "user-id",
        organizationId: "organization-id",
        capabilities: ["credentials:manage"],
      });
      expect(mocks.calls).toEqual([]);
    });

    it("revokes only the new deploy credential when the membership changes mid-exchange", async () => {
      mocks.createManagementToken.mockRejectedValue(
        new ManagementTokenRefusedError("The membership changed."),
      );

      const response = await POST(body({ management_token: true }));

      expect(await response.json()).toMatchObject({ error: "invalid_scope" });
      expect(mocks.revokeDeploymentCredentialToken).toHaveBeenCalledWith(
        `hqdp_v1_${"c".repeat(43)}`,
      );
      expect(mocks.revokePriorCliDeployCredentials).not.toHaveBeenCalled();
    });

    it("revokes the deploy credential when issuing the management token fails unexpectedly", async () => {
      mocks.createManagementToken.mockRejectedValue(new Error("database unavailable"));

      await expect(POST(body({ management_token: true }))).rejects.toThrow("database unavailable");

      expect(mocks.revokeDeploymentCredentialToken).toHaveBeenCalledWith(
        `hqdp_v1_${"c".repeat(43)}`,
      );
      expect(mocks.revokePriorCliDeployCredentials).not.toHaveBeenCalled();
    });

    it("discards the new sign-in when replacing the last one fails", async () => {
      mocks.revokePriorCliDeployCredentials.mockRejectedValue(new Error("database unavailable"));

      await expect(POST(body({ management_token: true }))).rejects.toThrow("database unavailable");

      expect(mocks.revokeDeploymentCredentialToken).toHaveBeenCalledWith(
        `hqdp_v1_${"c".repeat(43)}`,
      );
      expect(mocks.revokeManagementTokenByValue).toHaveBeenCalledWith(`hqmt_v1_${"m".repeat(43)}`);
    });

    it("signs a management token out on DELETE", async () => {
      const token = `hqmt_v1_${"e".repeat(43)}`;
      const response = await DELETE(
        new Request("https://cloud.hypequery.com/api/cli/token", {
          method: "DELETE",
          headers: { Authorization: `Bearer ${token}` },
        }),
      );

      expect(response.status).toBe(204);
      expect(mocks.revokeManagementTokenByValue).toHaveBeenCalledWith(token);
      expect(mocks.revokeDeploymentCredentialToken).not.toHaveBeenCalled();
    });
  });
});

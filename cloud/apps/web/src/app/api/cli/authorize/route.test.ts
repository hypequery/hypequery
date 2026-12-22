import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  createCliAuthorizationCode: vi.fn(),
  getDefaultDeploymentTarget: vi.fn(),
  getOrganizationRequestContext: vi.fn(),
  isSameOriginRequest: vi.fn(),
  getDeploymentTargetByProjectId: vi.fn(),
}));

vi.mock("@/lib/cli-auth/store", () => ({
  createCliAuthorizationCode: mocks.createCliAuthorizationCode,
}));
// The real role policy (0019 §3: Developers may sign in); only the message is stubbed.
vi.mock("@/lib/cli-auth/policy", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/cli-auth/policy")>()),
  CLI_ENVIRONMENT_UNSUPPORTED: "hypequery has no environments.",
}));
vi.mock("@/lib/cli-auth/pkce", () => ({
  isCliAuthState: (value: string) => value.length >= 16,
  parseLoopbackRedirectUri: (value: string) =>
    value === "http://127.0.0.1:49152/callback" ? value : null,
}));
vi.mock("@/lib/projects/branch-target", () => ({
  isGitBranchName: (branch: string) => branch.length > 0 && !branch.includes(".."),
}));
vi.mock("@/lib/http/same-origin", () => ({
  isSameOriginRequest: mocks.isSameOriginRequest,
}));
vi.mock("@/lib/organizations/request-context", () => ({
  getOrganizationRequestContext: mocks.getOrganizationRequestContext,
}));
vi.mock("@/lib/projects/provisioning", () => ({
  getDefaultDeploymentTarget: mocks.getDefaultDeploymentTarget,
  getDeploymentTargetByProjectId: mocks.getDeploymentTargetByProjectId,
}));

import { POST } from "./route";

function request(
  body: Record<string, unknown> = {
    redirectUri: "http://127.0.0.1:49152/callback",
    codeChallenge: "a".repeat(43),
    codeChallengeMethod: "S256",
    state: "b".repeat(32),
  },
) {
  return new Request("https://cloud.hypequery.com/api/cli/authorize", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Origin: "https://cloud.hypequery.com",
    },
    body: JSON.stringify(body),
  });
}

describe("CLI authorization approval route", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.isSameOriginRequest.mockReturnValue(true);
    mocks.getOrganizationRequestContext.mockResolvedValue({
      membership: { role: "owner" },
      organization: { id: "organization-id" },
      session: { user: { id: "user-id" } },
    });
    mocks.getDefaultDeploymentTarget.mockResolvedValue({ project: { id: "project-id" } });
    mocks.getDeploymentTargetByProjectId.mockImplementation(
      async (_organizationId: string, projectId: string) =>
        projectId === "other-project-id" ? { project: { id: "other-project-id" } } : null,
    );
    mocks.createCliAuthorizationCode.mockResolvedValue(`hqac_v1_${"c".repeat(43)}`);
  });

  it("keeps the selected project when Git branch context is supplied", async () => {
    const response = await POST(
      request({
        redirectUri: "http://127.0.0.1:49152/callback",
        codeChallenge: "a".repeat(43),
        codeChallengeMethod: "S256",
        state: "b".repeat(32),
        branch: "feature/customer-retention",
      }),
    );

    expect(response.status).toBe(200);
    expect(mocks.createCliAuthorizationCode).toHaveBeenCalledWith(
      expect.objectContaining({
        projectId: "project-id",
      }),
    );
  });

  it("rejects invalid Git branch names", async () => {
    const response = await POST(
      request({
        redirectUri: "http://127.0.0.1:49152/callback",
        codeChallenge: "a".repeat(43),
        codeChallengeMethod: "S256",
        state: "b".repeat(32),
        branch: "feature/../main",
      }),
    );

    expect(response.status).toBe(400);
    expect(mocks.createCliAuthorizationCode).not.toHaveBeenCalled();
  });

  it("refuses an environment: the app has projects only", async () => {
    const response = await POST(
      request({
        redirectUri: "http://127.0.0.1:49152/callback",
        codeChallenge: "a".repeat(43),
        codeChallengeMethod: "S256",
        state: "b".repeat(32),
        branch: "main",
        environment: "development",
      }),
    );

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual({
      error: "hypequery has no environments.",
    });
    expect(mocks.createCliAuthorizationCode).not.toHaveBeenCalled();
  });

  it("authorizes the project the member picked", async () => {
    const response = await POST(
      request({
        redirectUri: "http://127.0.0.1:49152/callback",
        codeChallenge: "a".repeat(43),
        codeChallengeMethod: "S256",
        state: "b".repeat(32),
        projectId: "other-project-id",
      }),
    );

    expect(response.status).toBe(200);
    expect(mocks.getDeploymentTargetByProjectId).toHaveBeenCalledWith(
      "organization-id",
      "other-project-id",
    );
    expect(mocks.createCliAuthorizationCode).toHaveBeenCalledWith(
      expect.objectContaining({ projectId: "other-project-id" }),
    );
  });

  it("refuses a project outside the organisation", async () => {
    const response = await POST(
      request({
        redirectUri: "http://127.0.0.1:49152/callback",
        codeChallenge: "a".repeat(43),
        codeChallengeMethod: "S256",
        state: "b".repeat(32),
        projectId: "foreign-project-id",
      }),
    );

    expect(response.status).toBe(404);
    expect(mocks.createCliAuthorizationCode).not.toHaveBeenCalled();
  });

  it("issues a loopback code only after owner approval", async () => {
    const response = await POST(request());

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(mocks.createCliAuthorizationCode).toHaveBeenCalledWith({
      projectId: "project-id",
      userId: "user-id",
      codeChallenge: "a".repeat(43),
      redirectUri: "http://127.0.0.1:49152/callback",
      managementToken: false,
    });
    await expect(response.json()).resolves.toEqual({
      redirectTo: `http://127.0.0.1:49152/callback?code=hqac_v1_${"c".repeat(43)}&state=${"b".repeat(32)}`,
    });
  });

  it("records management access on the code only when the approved page named it", async () => {
    await POST(
      request({
        redirectUri: "http://127.0.0.1:49152/callback",
        codeChallenge: "a".repeat(43),
        codeChallengeMethod: "S256",
        state: "b".repeat(32),
        managementToken: true,
      }),
    );
    expect(mocks.createCliAuthorizationCode).toHaveBeenLastCalledWith(
      expect.objectContaining({ managementToken: true }),
    );

    const malformed = await POST(
      request({
        redirectUri: "http://127.0.0.1:49152/callback",
        codeChallenge: "a".repeat(43),
        codeChallengeMethod: "S256",
        state: "b".repeat(32),
        managementToken: "true",
      }),
    );
    expect(malformed.status).toBe(400);
    expect(mocks.createCliAuthorizationCode).toHaveBeenCalledOnce();
  });

  it("rejects cross-origin approval before reading the session", async () => {
    mocks.isSameOriginRequest.mockReturnValue(false);
    const response = await POST(request());

    expect(response.status).toBe(403);
    expect(mocks.getOrganizationRequestContext).not.toHaveBeenCalled();
    expect(mocks.createCliAuthorizationCode).not.toHaveBeenCalled();
  });

  it("lets a Developer sign the CLI in with their own role (0019 §3)", async () => {
    mocks.getOrganizationRequestContext.mockResolvedValue({
      membership: { role: "member" },
      organization: { id: "organization-id" },
      session: { user: { id: "user-id" } },
    });
    const response = await POST(request());

    expect(response.status).toBe(200);
    expect(mocks.createCliAuthorizationCode).toHaveBeenCalledOnce();
  });

  it("rejects Analysts", async () => {
    mocks.getOrganizationRequestContext.mockResolvedValue({
      membership: { role: "analyst" },
      organization: { id: "organization-id" },
      session: { user: { id: "user-id" } },
    });
    const response = await POST(request());

    expect(response.status).toBe(403);
    expect(mocks.createCliAuthorizationCode).not.toHaveBeenCalled();
  });

  it("requires an explicit S256 challenge method", async () => {
    const response = await POST(
      request({
        redirectUri: "http://127.0.0.1:49152/callback",
        codeChallenge: "a".repeat(43),
        codeChallengeMethod: "plain",
        state: "b".repeat(32),
      }),
    );

    expect(response.status).toBe(400);
    expect(mocks.createCliAuthorizationCode).not.toHaveBeenCalled();
  });
});

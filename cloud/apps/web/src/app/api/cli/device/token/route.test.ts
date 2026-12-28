import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  pollDeviceAuthorization: vi.fn(),
  restoreDeviceApproval: vi.fn(),
  createManagementToken: vi.fn(),
}));

vi.mock("@/lib/cli-auth/device-store", () => ({
  pollDeviceAuthorization: mocks.pollDeviceAuthorization,
  restoreDeviceApproval: mocks.restoreDeviceApproval,
}));
vi.mock("@/lib/management-tokens/store", () => {
  class ManagementTokenRefusedError extends Error {}
  return {
    ManagementTokenRefusedError,
    createManagementToken: mocks.createManagementToken,
  };
});

import { ManagementTokenRefusedError } from "@/lib/management-tokens/store";
import { POST } from "./route";

const originalAuthUrl = process.env.BETTER_AUTH_URL;
const deviceCode = `hqdc_v1_${"d".repeat(43)}`;
const grantType = "urn:ietf:params:oauth:grant-type:device_code";

function poll(body: Record<string, string> = { grant_type: grantType, device_code: deviceCode }) {
  return POST(
    new Request("https://cloud.hypequery.com/api/cli/device/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(body).toString(),
    }),
  );
}

const approved = {
  kind: "approved",
  authorization: {
    id: "device-1",
    userId: "user-1",
    organizationId: "org-1",
    project: { id: "project-billing", slug: "billing", protocolName: "acme:billing" },
    projectLimited: false,
    requestedCapabilities: null,
  },
};

describe("device token route", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.BETTER_AUTH_URL = "https://cloud.hypequery.com";
    mocks.restoreDeviceApproval.mockResolvedValue(true);
    mocks.createManagementToken.mockImplementation(async (input: Record<string, unknown>) => ({
      id: "token-1",
      token: `hqmt_v1_${"m".repeat(43)}`,
      tokenPrefix: "hqmt_v1_mmmmmmmm…",
      organizationId: input.organizationId,
      projectId: input.projectId,
      capabilities: input.capabilities ?? null,
      role: "member",
      createdAt: new Date("2026-11-13T12:00:00.000Z"),
      expiresAt: new Date("2026-12-13T12:00:00.000Z"),
    }));
  });
  afterEach(() => {
    process.env.BETTER_AUTH_URL = originalAuthUrl;
    vi.unstubAllEnvs();
  });

  it.each([
    [
      { kind: "authorization_pending", interval: 5 },
      { error: "authorization_pending", interval: 5 },
    ],
    [
      { kind: "slow_down", interval: 10 },
      { error: "slow_down", interval: 10 },
    ],
    [{ kind: "access_denied" }, { error: "access_denied" }],
    [{ kind: "expired_token" }, { error: "expired_token" }],
    [{ kind: "invalid_grant" }, { error: "invalid_grant" }],
  ])("answers %o with an RFC 8628 error", async (result, expected) => {
    mocks.pollDeviceAuthorization.mockResolvedValue(result);
    const response = await poll();
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject(expected);
    expect(mocks.createManagementToken).not.toHaveBeenCalled();
  });

  it("issues a device management token once approved, capped and bound to the approver", async () => {
    mocks.pollDeviceAuthorization.mockResolvedValue(approved);
    const response = await poll();
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const body = (await response.json()) as Record<string, unknown>;
    expect(body).toMatchObject({
      access_token: `hqmt_v1_${"m".repeat(43)}`,
      management_token: `hqmt_v1_${"m".repeat(43)}`,
      token_type: "Bearer",
      expires_in: 30 * 24 * 60 * 60,
      management_api: "https://cloud.hypequery.com/v1",
      organization_id: "org-1",
      project: "billing",
      project_limited: false,
      // The default project, so `deploy` works at once; --project still overrides it.
      deployment_endpoint: "https://cloud.hypequery.com/v1/deployments/submissions",
      deployment_target: { project: "acme:billing", environment: "production" },
    });
    expect(body.capabilities).toContain("deployment:publish");
    expect(body.capabilities).not.toContain("credentials:manage");
    expect(mocks.createManagementToken).toHaveBeenCalledWith({
      userId: "user-1",
      organizationId: "org-1",
      // Not limited: the project is only the CLI's default.
      projectId: null,
      label: "hypequery CLI device sign-in",
      createdVia: "device",
      capabilities: null,
      auditMetadata: { deviceSignInId: "device-1" },
    });
  });

  it("limits the token to the project the CLI asked for", async () => {
    mocks.pollDeviceAuthorization.mockResolvedValue({
      kind: "approved",
      authorization: {
        ...approved.authorization,
        projectLimited: true,
        requestedCapabilities: ["workspace:view"],
      },
    });
    const response = await poll();
    expect(await response.json()).toMatchObject({
      project_limited: true,
      capabilities: ["workspace:view"],
      // As loopback sign-in returns them, so the CLI can deploy at once.
      deployment_endpoint: "https://cloud.hypequery.com/v1/deployments/submissions",
      deployment_target: { project: "acme:billing", environment: "production" },
    });
    expect(mocks.createManagementToken).toHaveBeenCalledWith(
      expect.objectContaining({ projectId: "project-billing", capabilities: ["workspace:view"] }),
    );
  });

  it("names no deployment target for an organisation without a project", async () => {
    mocks.pollDeviceAuthorization.mockResolvedValue({
      kind: "approved",
      authorization: { ...approved.authorization, project: null },
    });
    const body = (await (await poll()).json()) as Record<string, unknown>;
    expect(body).toMatchObject({ project: null });
    expect(body).not.toHaveProperty("deployment_target");
    expect(body).not.toHaveProperty("deployment_endpoint");
  });

  it("denies when the approver's membership changed since approving", async () => {
    mocks.pollDeviceAuthorization.mockResolvedValue(approved);
    mocks.createManagementToken.mockRejectedValue(
      new ManagementTokenRefusedError("Not a member of this organisation."),
    );
    const response = await poll();
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: "access_denied" });
    // A refusal is final: the approval stays spent.
    expect(mocks.restoreDeviceApproval).not.toHaveBeenCalled();
  });

  it("hands the approval back when minting fails, so the next poll can succeed", async () => {
    mocks.pollDeviceAuthorization.mockResolvedValue(approved);
    mocks.createManagementToken.mockRejectedValueOnce(new Error("connection reset"));
    await expect(poll()).rejects.toThrow("connection reset");
    expect(mocks.restoreDeviceApproval).toHaveBeenCalledWith({ id: "device-1" });

    expect((await poll()).status).toBe(200);
    expect(mocks.restoreDeviceApproval).toHaveBeenCalledTimes(1);
  });

  it("still reports the mint failure when the approval can't be handed back", async () => {
    mocks.pollDeviceAuthorization.mockResolvedValue(approved);
    mocks.createManagementToken.mockRejectedValueOnce(new Error("connection reset"));
    mocks.restoreDeviceApproval.mockRejectedValueOnce(new Error("still down"));
    await expect(poll()).rejects.toThrow("connection reset");
  });

  it("fails before claiming an approval when the app origin isn't configured", async () => {
    vi.stubEnv("NODE_ENV", "production");
    delete process.env.BETTER_AUTH_URL;
    mocks.pollDeviceAuthorization.mockResolvedValue(approved);

    await expect(poll()).rejects.toThrow("BETTER_AUTH_URL");
    expect(mocks.pollDeviceAuthorization).not.toHaveBeenCalled();
  });

  it("refuses other grant types and malformed device codes without polling", async () => {
    const wrongGrant = await poll({ grant_type: "authorization_code", device_code: deviceCode });
    expect(await wrongGrant.json()).toMatchObject({ error: "unsupported_grant_type" });
    const malformed = await poll({ grant_type: grantType, device_code: "hqdc_v1_short" });
    expect(await malformed.json()).toMatchObject({ error: "invalid_grant" });
    const missing = await poll({ grant_type: grantType });
    expect(await missing.json()).toMatchObject({ error: "invalid_request" });
    expect(mocks.pollDeviceAuthorization).not.toHaveBeenCalled();
  });
});

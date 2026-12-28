import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getDefaultDeploymentTarget: vi.fn(),
  getOrganizationRequestContext: vi.fn(),
  isSameOriginRequest: vi.fn(),
  provisionDeploymentTarget: vi.fn(),
  updateDeploymentTarget: vi.fn(),
  hasClickHouseConnection: vi.fn(),
  readManagedBy: vi.fn(),
  serverEnvironment: vi.fn(),
}));

const { ProjectExistsError } = vi.hoisted(() => ({
  ProjectExistsError: class extends Error {},
}));

vi.mock("@/lib/clickhouse/connection-store", () => ({
  hasClickHouseConnection: mocks.hasClickHouseConnection,
}));
vi.mock("@/lib/config/server-environment", () => ({ serverEnvironment: mocks.serverEnvironment }));
vi.mock("@/lib/semantic-draft/draft/store", () => ({ readManagedBy: mocks.readManagedBy }));

vi.mock("@/lib/http/same-origin", () => ({
  isSameOriginRequest: mocks.isSameOriginRequest,
}));
vi.mock("@/lib/organizations/request-context", () => ({
  getOrganizationRequestContext: mocks.getOrganizationRequestContext,
}));
vi.mock("@/lib/projects/provisioning", () => ({
  ProjectExistsError,
  getDefaultDeploymentTarget: mocks.getDefaultDeploymentTarget,
  provisionDeploymentTarget: mocks.provisionDeploymentTarget,
  updateDeploymentTarget: mocks.updateDeploymentTarget,
}));

import { GET, PATCH, POST } from "./route";

function request(body: unknown, method = "POST") {
  return new Request("https://cloud.hypequery.com/api/onboarding/deployment-target", {
    method,
    headers: {
      "Content-Type": "application/json",
      Origin: "https://cloud.hypequery.com",
    },
    body: JSON.stringify(body),
  });
}

const input = {
  project: { name: "Customer Data", slug: "customer-data" },
};

describe("onboarding deployment target", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.isSameOriginRequest.mockReturnValue(true);
    mocks.getOrganizationRequestContext.mockResolvedValue({
      organization: { id: "organization-id", slug: "acme" },
      membership: { role: "owner" },
    });
    mocks.getDefaultDeploymentTarget.mockResolvedValue(null);
    mocks.provisionDeploymentTarget.mockResolvedValue({
      project: {
        id: "project-id",
        name: input.project.name,
        slug: input.project.slug,
        protocolName: "acme:customer-data",
        endpointSlug: "acme-endpoint",
        currentRevision: null,
      },
      target: {
        project: "acme:customer-data",
        environment: "production",
      },
    });
    mocks.updateDeploymentTarget.mockResolvedValue({
      project: {
        id: "project-id",
        name: input.project.name,
        slug: input.project.slug,
        protocolName: "acme:customer-data",
        endpointSlug: "acme-endpoint",
        currentRevision: null,
      },
      target: {
        project: "acme:customer-data",
        environment: "production",
      },
    });
  });

  it("offers the AI chat once ClickHouse is connected and code has not taken over", async () => {
    const target = await mocks.provisionDeploymentTarget();
    mocks.getDefaultDeploymentTarget.mockResolvedValue(target);
    mocks.serverEnvironment.mockReturnValue({ anthropicEnabled: true });
    mocks.hasClickHouseConnection.mockResolvedValue(true);
    mocks.readManagedBy.mockResolvedValue(null);
    const available = async () =>
      (await (await GET(request(undefined, "GET"))).json()).aiAvailable as boolean;

    expect(await available()).toBe(true);
    mocks.readManagedBy.mockResolvedValue("code");
    expect(await available()).toBe(false);
    mocks.readManagedBy.mockResolvedValue("chat");
    mocks.hasClickHouseConnection.mockResolvedValue(false);
    expect(await available()).toBe(false);
    mocks.hasClickHouseConnection.mockResolvedValue(true);
    mocks.serverEnvironment.mockReturnValue({ anthropicEnabled: false });
    expect(await available()).toBe(false);
  });

  it("creates the project", async () => {
    const response = await POST(request(input));

    expect(response.status).toBe(200);
    expect(mocks.provisionDeploymentTarget).toHaveBeenCalledWith(
      { id: "organization-id", slug: "acme" },
      input,
    );
    await expect(response.json()).resolves.toMatchObject({
      target: {
        project: { slug: "customer-data" },
        target: { project: "acme:customer-data", environment: "production" },
      },
    });
  });

  it("rejects invalid slugs", async () => {
    const response = await POST(
      request({
        ...input,
        project: { ...input.project, slug: "Customer Data" },
      }),
    );

    expect(response.status).toBe(400);
    expect(mocks.provisionDeploymentTarget).not.toHaveBeenCalled();
  });

  it("rejects unexpected environment input", async () => {
    const response = await POST(
      request({
        ...input,
        environment: { name: "Development", slug: "dev" },
      }),
    );

    expect(response.status).toBe(400);
    expect(mocks.provisionDeploymentTarget).not.toHaveBeenCalled();
  });

  it("does not let ordinary members create a target", async () => {
    mocks.getOrganizationRequestContext.mockResolvedValue({
      organization: { id: "organization-id", slug: "acme" },
      membership: { role: "member" },
    });

    const response = await POST(request(input));

    expect(response.status).toBe(403);
    expect(mocks.provisionDeploymentTarget).not.toHaveBeenCalled();
  });

  it("rejects cross-origin creation before reading the session", async () => {
    mocks.isSameOriginRequest.mockReturnValue(false);

    const response = await POST(request(input));

    expect(response.status).toBe(403);
    expect(mocks.getOrganizationRequestContext).not.toHaveBeenCalled();
    expect(mocks.provisionDeploymentTarget).not.toHaveBeenCalled();
  });

  it("updates the selected project, resolving it from the request's project cookie", async () => {
    mocks.getDefaultDeploymentTarget.mockResolvedValue({
      project: {
        id: "project-id",
        name: "Analytics",
        slug: "analytics",
        protocolName: "acme:analytics",
        endpointSlug: "acme-endpoint",
        currentRevision: null,
      },
      target: { project: "acme:analytics", environment: "production" },
    });

    const patch = request(input, "PATCH");
    patch.headers.set("cookie", "hypequery-project=project-b");
    const response = await PATCH(patch);

    expect(response.status).toBe(200);
    // The guard and the update both read the selected project, not the oldest one.
    expect(mocks.getDefaultDeploymentTarget).toHaveBeenCalledWith("organization-id", patch.headers);
    expect(mocks.updateDeploymentTarget).toHaveBeenCalledWith(
      { id: "organization-id", slug: "acme" },
      patch.headers,
      input,
    );
  });

  it("keeps the project slug stable after the first deployment", async () => {
    mocks.getDefaultDeploymentTarget.mockResolvedValue({
      project: {
        id: "project-id",
        name: "Analytics",
        slug: "analytics",
        protocolName: "acme:analytics",
        endpointSlug: "acme-endpoint",
        currentRevision: "release-1",
      },
      target: { project: "acme:analytics", environment: "production" },
    });

    const response = await PATCH(request(input, "PATCH"));

    expect(response.status).toBe(409);
    expect(mocks.updateDeploymentTarget).not.toHaveBeenCalled();
  });

  it("names a taken slug, and doesn't blame the slug for another failure", async () => {
    mocks.getDefaultDeploymentTarget.mockResolvedValue({
      project: { id: "project-id", slug: "analytics", currentRevision: null },
    });
    mocks.updateDeploymentTarget.mockRejectedValueOnce(new ProjectExistsError());
    const taken = await PATCH(request(input, "PATCH"));
    expect(taken.status).toBe(409);
    expect((await taken.json()).error).toContain("slug");

    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    mocks.updateDeploymentTarget.mockRejectedValueOnce(new Error("database is down"));
    const failed = await PATCH(request(input, "PATCH"));
    expect(failed.status).toBe(500);
    expect((await failed.json()).error).not.toContain("slug");
    expect(logged).toHaveBeenCalled();
    logged.mockRestore();
  });
});

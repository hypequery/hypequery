import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getDefaultDeploymentTarget: vi.fn(),
  getOrganizationRequestContext: vi.fn(),
  isSameOriginRequest: vi.fn(),
  saveProjectQueryTime: vi.fn(),
}));

vi.mock("@/lib/project-connection/connection-service", () => ({
  readProjectConnection: vi.fn(),
  saveProjectConnection: vi.fn(),
  saveProjectQueryTime: mocks.saveProjectQueryTime,
}));
vi.mock("@/lib/http/same-origin", () => ({ isSameOriginRequest: mocks.isSameOriginRequest }));
vi.mock("@/lib/organizations/request-context", () => ({
  getOrganizationRequestContext: mocks.getOrganizationRequestContext,
}));
vi.mock("@/lib/projects/provisioning", () => ({
  getDefaultDeploymentTarget: mocks.getDefaultDeploymentTarget,
}));

import { PATCH } from "./route";

function patch(body: unknown) {
  return PATCH(
    new Request("https://cloud.hypequery.com/api/clickhouse/connection", {
      method: "PATCH",
      headers: { origin: "https://cloud.hypequery.com", "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
  );
}

describe("PATCH /api/clickhouse/connection: maximum query time", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.isSameOriginRequest.mockReturnValue(true);
    mocks.getOrganizationRequestContext.mockResolvedValue({
      organization: { id: "org-1" },
      membership: { role: "admin" },
      session: { user: { id: "user-1" } },
    });
    mocks.getDefaultDeploymentTarget.mockResolvedValue({ project: { id: "project-1" } });
    mocks.saveProjectQueryTime.mockImplementation(async (_scope, seconds) => ({
      status: "saved",
      maxQuerySeconds: seconds,
    }));
  });

  it("saves a limit from 30 to 300 seconds, or the default", async () => {
    for (const maxQuerySeconds of [30, 120, 300, null]) {
      const response = await patch({ maxQuerySeconds });
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ maxQuerySeconds });
    }
    expect(mocks.saveProjectQueryTime).toHaveBeenCalledWith(
      expect.objectContaining({ organizationId: "org-1", userId: "user-1" }),
      120,
    );
  });

  it("refuses anything outside the range, or anything else in the body", async () => {
    for (const body of [
      { maxQuerySeconds: 29 },
      { maxQuerySeconds: 301 },
      { maxQuerySeconds: 60.5 },
      { maxQuerySeconds: "60" },
      { maxQuerySeconds: 60, host: "https://elsewhere" },
      {},
    ]) {
      expect((await patch(body)).status).toBe(400);
    }
    expect(mocks.saveProjectQueryTime).not.toHaveBeenCalled();
  });

  it("is for roles that manage the connection only", async () => {
    mocks.getOrganizationRequestContext.mockResolvedValue({
      organization: { id: "org-1" },
      membership: { role: "member" },
      session: { user: { id: "user-1" } },
    });
    expect((await patch({ maxQuerySeconds: 120 })).status).toBe(403);
    expect(mocks.saveProjectQueryTime).not.toHaveBeenCalled();
  });

  it("refuses a cross-origin request", async () => {
    mocks.isSameOriginRequest.mockReturnValue(false);
    expect((await patch({ maxQuerySeconds: 120 })).status).toBe(403);
  });

  it("says why a limit the profile can't honour was refused", async () => {
    mocks.saveProjectQueryTime.mockResolvedValue({
      status: "profile-limit",
      message: "Your ClickHouse user's profile stops queries after 25 seconds.",
    });
    const response = await patch({ maxQuerySeconds: 120 });
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({
      error: "Your ClickHouse user's profile stops queries after 25 seconds.",
    });
  });
});

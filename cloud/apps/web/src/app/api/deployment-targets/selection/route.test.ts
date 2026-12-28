import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { hostOnlyCookieProblems } from "@/lib/http/host-only-cookie";

const mocks = vi.hoisted(() => ({
  getDeploymentTargetByProjectId: vi.fn(),
  getOrganizationRequestContext: vi.fn(),
  isSameOriginRequest: vi.fn(),
}));

vi.mock("@/lib/http/same-origin", () => ({
  isSameOriginRequest: mocks.isSameOriginRequest,
}));
vi.mock("@/lib/organizations/request-context", () => ({
  getOrganizationRequestContext: mocks.getOrganizationRequestContext,
}));
vi.mock("@/lib/projects/provisioning", () => ({
  DEPLOYMENT_TARGET_COOKIE: "hypequery-project",
  getDeploymentTargetByProjectId: mocks.getDeploymentTargetByProjectId,
}));

import { PUT } from "./route";

const projectId = "e80eea42-a66a-43b5-9431-c20f4cd4d276";

function request() {
  return new Request("https://cloud.hypequery.com/api/deployment-targets/selection", {
    method: "PUT",
    headers: {
      "Content-Type": "application/json",
      Origin: "https://cloud.hypequery.com",
    },
    body: JSON.stringify({ projectId }),
  });
}

describe("project selection", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.isSameOriginRequest.mockReturnValue(true);
    mocks.getOrganizationRequestContext.mockResolvedValue({
      organization: { id: "organization-id" },
      membership: { role: "member" },
    });
    mocks.getDeploymentTargetByProjectId.mockResolvedValue({
      project: { id: projectId },
    });
  });

  it("persists a project owned by the active organisation", async () => {
    const response = await PUT(request());

    expect(response.status).toBe(200);
    expect(mocks.getDeploymentTargetByProjectId).toHaveBeenCalledWith("organization-id", projectId);
    expect(response.headers.get("set-cookie")).toContain(`hypequery-project=${projectId}`);
  });

  describe("in production", () => {
    afterEach(() => {
      vi.unstubAllEnvs();
    });

    it("sets a host-only, Secure selection cookie", async () => {
      vi.stubEnv("NODE_ENV", "production");
      vi.stubEnv("BETTER_AUTH_URL", "https://cloud.hypequery.com");

      const response = await PUT(request());

      const cookies = response.headers.getSetCookie();
      expect(cookies).toHaveLength(1);
      expect(hostOnlyCookieProblems(cookies[0]!, { secure: true })).toEqual([]);
    });

    it("leaves out Secure on an instance served over http, where Safari drops it", async () => {
      vi.stubEnv("NODE_ENV", "production");
      vi.stubEnv("BETTER_AUTH_URL", "http://localhost:3000");

      const [cookie] = (await PUT(request())).headers.getSetCookie();

      expect(cookie).not.toMatch(/;\s*secure/i);
      expect(hostOnlyCookieProblems(cookie!, { secure: false })).toEqual([]);
    });
  });

  it("rejects a target outside the active organisation", async () => {
    mocks.getDeploymentTargetByProjectId.mockResolvedValue(null);

    const response = await PUT(request());

    expect(response.status).toBe(404);
    expect(response.headers.get("set-cookie")).toBeNull();
  });

  it("rejects cross-origin selection", async () => {
    mocks.isSameOriginRequest.mockReturnValue(false);

    const response = await PUT(request());

    expect(response.status).toBe(403);
    expect(mocks.getOrganizationRequestContext).not.toHaveBeenCalled();
  });
});

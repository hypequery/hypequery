import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { hostOnlyCookieProblems } from "@/lib/http/host-only-cookie";

const mocks = vi.hoisted(() => ({
  getOrganizationRequestContext: vi.fn(),
  isSameOriginRequest: vi.fn(),
  listDeploymentTargets: vi.fn(),
  provisionDeploymentTarget: vi.fn(),
  ProjectExistsError: class extends Error {
    constructor(readonly slug: string) {
      super("exists");
    }
  },
}));

vi.mock("@/lib/http/same-origin", () => ({
  isSameOriginRequest: mocks.isSameOriginRequest,
}));
vi.mock("@/lib/organizations/request-context", () => ({
  getOrganizationRequestContext: mocks.getOrganizationRequestContext,
}));
vi.mock("@/lib/projects/provisioning", () => ({
  DEPLOYMENT_TARGET_COOKIE: "hypequery-project",
  listDeploymentTargets: mocks.listDeploymentTargets,
  ProjectExistsError: mocks.ProjectExistsError,
  provisionDeploymentTarget: mocks.provisionDeploymentTarget,
}));

import { POST } from "./route";

const projectId = "4d50c6b7-68cc-4a0a-bc62-fec302c3e739";
const target = {
  project: {
    id: projectId,
    name: "Main",
    slug: "main",
    protocolName: "acme:main",
    endpointSlug: "acme-main",
    currentRevision: null,
  },
  target: { project: "acme:main", environment: "production" },
};

function request(body: unknown) {
  return new Request("https://cloud.hypequery.com/api/deployment-targets", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Origin: "https://cloud.hypequery.com",
    },
    body: JSON.stringify(body),
  });
}

describe("project creation", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.isSameOriginRequest.mockReturnValue(true);
    mocks.getOrganizationRequestContext.mockResolvedValue({
      organization: { id: "organization-id", slug: "acme" },
      membership: { role: "owner" },
    });
    mocks.provisionDeploymentTarget.mockResolvedValue(target);
  });

  it("creates a project and selects it", async () => {
    const response = await POST(
      request({
        project: { name: "Customer Data", slug: "customer-data" },
      }),
    );

    expect(response.status).toBe(201);
    expect(mocks.provisionDeploymentTarget).toHaveBeenCalledWith(
      { id: "organization-id", slug: "acme" },
      {
        project: { name: "Customer Data", slug: "customer-data" },
        mustBeNew: true,
      },
    );
    expect(response.headers.get("set-cookie")).toContain(`hypequery-project=${projectId}`);
  });

  it("refuses a taken slug, and doesn't open the project that has it", async () => {
    mocks.provisionDeploymentTarget.mockRejectedValueOnce(new mocks.ProjectExistsError("main"));
    const response = await POST(request({ project: { name: "Main!", slug: "main" } }));
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({
      error: 'A project with the address "main" already exists. Choose a different name.',
    });
    expect(response.headers.get("set-cookie")).toBeNull();
  });

  it("refuses a project past the plan's limit with a 402 and the plan's code", async () => {
    const { PlanLimitError, planLimitRefusal } = await import("@/lib/billing/plan-limits");
    const { PLAN_CATALOG } = await import("@/lib/billing/plan-catalog");
    const refusal = planLimitRefusal("projects", "beta", PLAN_CATALOG.beta, new Date());
    mocks.provisionDeploymentTarget.mockRejectedValueOnce(new PlanLimitError(refusal));
    const response = await POST(request({ project: { name: "Second", slug: "second" } }));
    expect(response.status).toBe(402);
    expect(await response.json()).toEqual({
      error:
        "The Trial plan includes 1 project. An organisation Admin can upgrade to Build or Scale, or book a call to extend the trial: https://cal.com/luke-reilly-jdi9su/hypequery-chat",
      code: "HQ_CLOUD_PLAN_PROJECT_LIMIT",
      docsUrl: "https://hypequery.com/docs/errors/plan-project-limit",
      extendTrialUrl: "https://cal.com/luke-reilly-jdi9su/hypequery-chat",
    });
    expect(response.headers.get("set-cookie")).toBeNull();
  });

  describe("in production", () => {
    afterEach(() => {
      vi.unstubAllEnvs();
    });

    it("sets a host-only, Secure selection cookie", async () => {
      vi.stubEnv("NODE_ENV", "production");

      const response = await POST(
        request({
          project: { name: "Customer Data", slug: "customer-data" },
        }),
      );

      const cookies = response.headers.getSetCookie();
      expect(cookies).toHaveLength(1);
      expect(hostOnlyCookieProblems(cookies[0]!, { secure: true })).toEqual([]);
    });
  });

  it("does not let ordinary members create projects", async () => {
    mocks.getOrganizationRequestContext.mockResolvedValue({
      organization: { id: "organization-id", slug: "acme" },
      membership: { role: "member" },
    });

    const response = await POST(
      request({
        project: { name: "Customer Data", slug: "customer-data" },
      }),
    );

    expect(response.status).toBe(403);
    expect(mocks.provisionDeploymentTarget).not.toHaveBeenCalled();
  });

  it("refuses an environment: the app has projects only", async () => {
    const response = await POST(
      request({
        projectId,
        environment: { name: "Development", slug: "development" },
      }),
    );

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual({
      error: "hypequery has no environments. Create a project instead.",
    });
    expect(mocks.provisionDeploymentTarget).not.toHaveBeenCalled();
  });

  it("rejects cross-origin creation before reading the session", async () => {
    mocks.isSameOriginRequest.mockReturnValue(false);

    const response = await POST(request({}));

    expect(response.status).toBe(403);
    expect(mocks.getOrganizationRequestContext).not.toHaveBeenCalled();
  });
});

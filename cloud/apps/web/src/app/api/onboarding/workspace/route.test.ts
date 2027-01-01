import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  sameOrigin: vi.fn(),
  session: vi.fn(),
  context: vi.fn(),
  available: vi.fn(),
  createOrganization: vi.fn(),
  updateOrganization: vi.fn(),
  provision: vi.fn(),
  update: vi.fn(),
  getTarget: vi.fn(),
  deleteWhere: vi.fn(),
}));

const { EndpointSlugTakenError, PlanLimitError } = vi.hoisted(() => ({
  EndpointSlugTakenError: class extends Error {},
  PlanLimitError: class extends Error {
    refusal: unknown = null;
  },
}));

vi.mock("@/auth", () => ({
  auth: {
    api: {
      createOrganization: mocks.createOrganization,
      updateOrganization: mocks.updateOrganization,
    },
  },
}));
vi.mock("@/lib/http/same-origin", () => ({ isSameOriginRequest: mocks.sameOrigin }));
vi.mock("@/lib/organizations/request-context", () => ({
  getRequestSession: mocks.session,
  getOrganizationContext: mocks.context,
}));
vi.mock("@/lib/config/server-environment", () => ({ serverEnvironment: vi.fn() }));
vi.mock("@/lib/onboarding/workspace", () => ({
  isWorkspaceSlugAvailable: mocks.available,
  removeNewOrganization: mocks.deleteWhere,
}));
vi.mock("@/lib/billing/plan-limits", () => ({
  PLAN_LIMIT_STATUS: 402,
  PlanLimitError,
  planLimitBody: () => ({ error: "Plan limit." }),
}));
vi.mock("@/lib/projects/provisioning", () => ({
  EndpointSlugTakenError,
  getDefaultDeploymentTarget: mocks.getTarget,
  provisionDeploymentTarget: mocks.provision,
  updateDeploymentTarget: mocks.update,
}));

import { POST } from "./route";

const body = {
  organisation: { name: "Acme Co" },
  project: { name: "Production" },
  slug: "acme",
};
async function post(input: unknown = body) {
  const response = await POST(
    new Request("https://cloud.test/api/onboarding/workspace", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    }),
  );
  return { status: response.status, body: await response.json() };
}

describe("POST /api/onboarding/workspace", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.sameOrigin.mockReturnValue(true);
    mocks.session.mockResolvedValue({ user: { id: "u1" } });
    mocks.context.mockResolvedValue(null);
    mocks.available.mockResolvedValue(true);
    mocks.createOrganization.mockResolvedValue({ id: "org1" });
    mocks.provision.mockResolvedValue({ project: { id: "p1", endpointSlug: "acme" } });
  });

  it("creates the organisation and its project with the chosen slug", async () => {
    const result = await post();
    expect(result).toEqual({
      status: 200,
      body: { organizationId: "org1", target: { project: { id: "p1", endpointSlug: "acme" } } },
    });
    expect(mocks.createOrganization).toHaveBeenCalledWith(
      expect.objectContaining({ body: { name: "Acme Co", slug: "acme" } }),
    );
    expect(mocks.provision).toHaveBeenCalledWith(
      { id: "org1", slug: "acme" },
      { project: { name: "Production", slug: "production" }, endpointSlug: "acme" },
    );
  });

  it("refuses a cross-origin request or no session", async () => {
    mocks.sameOrigin.mockReturnValue(false);
    expect((await post()).status).toBe(403);
    mocks.sameOrigin.mockReturnValue(true);
    mocks.session.mockResolvedValue(null);
    expect((await post()).status).toBe(401);
  });

  it("revalidates the slug on the server", async () => {
    expect(await post({ ...body, slug: "Not Valid" })).toEqual({
      status: 400,
      body: { error: "Use lowercase letters, numbers and single hyphens.", field: "slug" },
    });
    expect((await post({ ...body, slug: "www" })).body.error).toBe("That URL is reserved.");
    expect(mocks.createOrganization).not.toHaveBeenCalled();
  });

  it("answers 409 for a taken slug", async () => {
    mocks.available.mockResolvedValue(false);
    expect(await post()).toEqual({
      status: 409,
      body: { error: "That URL is taken.", field: "slug" },
    });
    expect(mocks.createOrganization).not.toHaveBeenCalled();
  });

  it("answers 409 when the organisation slug is claimed between check and create", async () => {
    mocks.available.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    mocks.createOrganization.mockRejectedValue(new Error("ORGANIZATION_ALREADY_EXISTS"));
    expect((await post()).status).toBe(409);
    expect(mocks.provision).not.toHaveBeenCalled();
  });

  it("removes the new organisation when its address is claimed by another project", async () => {
    mocks.provision.mockRejectedValue(new EndpointSlugTakenError());
    expect(await post()).toEqual({
      status: 409,
      body: { error: "That URL is taken.", field: "slug" },
    });
    expect(mocks.deleteWhere).toHaveBeenCalledWith("org1");
  });

  it("removes the new organisation when its project can't be created", async () => {
    mocks.provision.mockRejectedValue(new Error("boom"));
    expect((await post()).status).toBe(500);
    expect(mocks.deleteWhere).toHaveBeenCalledWith("org1");
  });

  it("tells someone who may not create an organisation who to ask", async () => {
    mocks.createOrganization.mockRejectedValue({ statusCode: 403 });
    const result = await post();
    expect(result.status).toBe(403);
    expect(result.body.error).toContain("Ask whoever runs it");
  });

  describe("with an organisation", () => {
    const context = (role = "owner") => ({
      organization: { id: "org1", name: "Acme Co", slug: "acme-old" },
      membership: { role },
    });

    it("renames and moves an undeployed workspace", async () => {
      mocks.context.mockResolvedValue(context());
      mocks.getTarget.mockResolvedValue({
        project: { slug: "analytics", endpointSlug: "acme-old-analytics", currentRevision: null },
      });
      mocks.update.mockResolvedValue({ project: { id: "p1" } });
      expect((await post()).status).toBe(200);
      expect(mocks.available).toHaveBeenCalledWith("acme", "org1");
      expect(mocks.updateOrganization).toHaveBeenCalledWith(
        expect.objectContaining({ body: { organizationId: "org1", data: { slug: "acme" } } }),
      );
      expect(mocks.update).toHaveBeenCalledWith({ id: "org1", slug: "acme" }, expect.any(Headers), {
        project: { name: "Production", slug: "production" },
        endpointSlug: "acme",
      });
      expect(mocks.createOrganization).not.toHaveBeenCalled();
    });

    it("puts the organisation back when another project has the slug", async () => {
      mocks.context.mockResolvedValue(context());
      mocks.getTarget.mockResolvedValue({
        project: { slug: "analytics", endpointSlug: "acme-old-analytics", currentRevision: null },
      });
      mocks.update.mockRejectedValue(new EndpointSlugTakenError());
      expect(await post()).toEqual({
        status: 409,
        body: { error: "That URL is taken.", field: "slug" },
      });
      expect(mocks.updateOrganization).toHaveBeenCalledTimes(2);
      expect(mocks.updateOrganization).toHaveBeenLastCalledWith(
        expect.objectContaining({
          body: { organizationId: "org1", data: { name: "Acme Co", slug: "acme-old" } },
        }),
      );
    });

    it("keeps a deployed project's address", async () => {
      mocks.context.mockResolvedValue(context());
      mocks.getTarget.mockResolvedValue({
        project: { slug: "analytics", endpointSlug: "acme-old", currentRevision: "r1" },
      });
      mocks.update.mockResolvedValue({ project: { id: "p1" } });
      expect((await post()).status).toBe(200);
      expect(mocks.updateOrganization).not.toHaveBeenCalled();
      expect(mocks.update).toHaveBeenCalledWith(
        { id: "org1", slug: "acme-old" },
        expect.any(Headers),
        { project: { name: "Production", slug: "analytics" } },
      );
    });

    it("refuses a member who can't manage the organisation", async () => {
      mocks.context.mockResolvedValue(context("member"));
      expect((await post()).status).toBe(403);
      expect(mocks.update).not.toHaveBeenCalled();
    });
  });
});

import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  context: vi.fn(),
  target: vi.fn(),
  summary: vi.fn(),
}));

vi.mock("@/lib/organizations/request-context", () => ({
  getOrganizationRequestContext: mocks.context,
}));
vi.mock("@/lib/projects/provisioning", () => ({ getDefaultDeploymentTarget: mocks.target }));
vi.mock("@/lib/activation/store", () => ({ readProjectActivationSummary: mocks.summary }));

import { GET } from "./route";

const request = () => new Request("https://cloud.hypequery.com/api/activation");

beforeEach(() => {
  vi.clearAllMocks();
  mocks.context.mockResolvedValue({
    organization: { id: "organization-id" },
    membership: { role: "admin" },
  });
  mocks.target.mockResolvedValue({ project: { id: "project-id" } });
  mocks.summary.mockResolvedValue({
    milestones: { published_first_release: "2026-01-01T00:00:00.000Z" },
    externallyActivatedAt: null,
    nextAction: "ask-first-question",
  });
});

describe("activation summary", () => {
  it("returns safe setup state for the selected project", async () => {
    const response = await GET(request());
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({
      milestones: { published_first_release: "2026-01-01T00:00:00.000Z" },
      externallyActivatedAt: null,
      nextAction: "ask-first-question",
    });
    expect(mocks.summary).toHaveBeenCalledWith("project-id");
  });

  it("does not read activation state without workspace authority", async () => {
    mocks.context.mockResolvedValue(null);
    expect((await GET(request())).status).toBe(401);
    mocks.context.mockResolvedValue({
      organization: { id: "organization-id" },
      membership: { role: "analyst" },
    });
    expect((await GET(request())).status).toBe(403);
    expect(mocks.target).not.toHaveBeenCalled();
    expect(mocks.summary).not.toHaveBeenCalled();
  });

  it("returns not found when the organization has no selected project", async () => {
    mocks.target.mockResolvedValue(null);
    expect((await GET(request())).status).toBe(404);
    expect(mocks.summary).not.toHaveBeenCalled();
  });
});

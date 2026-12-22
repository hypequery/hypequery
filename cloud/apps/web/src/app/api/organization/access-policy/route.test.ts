import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  context: vi.fn(),
  save: vi.fn(),
}));

vi.mock("@/lib/organizations/request-context", () => ({
  getOrganizationRequestContext: mocks.context,
}));
vi.mock("@/lib/organizations/access-policy-service", () => ({
  saveOrganizationAccessPolicy: mocks.save,
}));
vi.mock("@/lib/http/same-origin", () => ({ isSameOriginRequest: () => true }));

import { GET } from "./route";

describe("organisation access-policy route", () => {
  beforeEach(() => vi.clearAllMocks());

  it("does not reveal the policy to roles without organization:manage", async () => {
    mocks.context.mockResolvedValue({
      membership: { role: "analyst" },
      organization: {
        metadata: {
          accessPolicy: { inviteMode: "approved-domains", approvedDomains: ["acme.com"] },
        },
      },
    });
    const response = await GET(new Request("https://cloud.example/api/organization/access-policy"));
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: "Forbidden." });
  });

  it("returns the policy to an admin", async () => {
    mocks.context.mockResolvedValue({
      membership: { role: "admin" },
      organization: {
        metadata: {
          accessPolicy: { inviteMode: "approved-domains", approvedDomains: ["acme.com"] },
        },
      },
    });
    const response = await GET(new Request("https://cloud.example/api/organization/access-policy"));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      policy: { inviteMode: "approved-domains", approvedDomains: ["acme.com"] },
    });
  });
});

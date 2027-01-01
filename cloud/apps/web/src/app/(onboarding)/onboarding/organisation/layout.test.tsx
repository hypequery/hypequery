import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

const mocks = vi.hoisted(() => ({
  session: vi.fn(),
  context: vi.fn(),
  target: vi.fn(),
  organizations: vi.fn(),
  creators: vi.fn(),
  redirect: vi.fn((to: string) => {
    throw new Error(`redirect:${to}`);
  }),
}));

vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("next/navigation", () => ({ redirect: mocks.redirect, usePathname: () => "" }));
vi.mock("@/auth", () => ({
  auth: { api: { getSession: mocks.session, listOrganizations: mocks.organizations } },
}));
vi.mock("@/lib/organizations/request-context", () => ({ getOrganizationContext: mocks.context }));
vi.mock("@/lib/config/server-environment", () => ({
  serverEnvironment: () => ({ organizationCreators: mocks.creators() }),
}));
vi.mock("@/lib/projects/provisioning", () => ({ getDefaultDeploymentTarget: mocks.target }));
vi.mock("@/lib/client/auth-client", () => ({ authClient: {} }));

import OrganisationStepLayout from "./layout";

const render = async () =>
  renderToStaticMarkup(await OrganisationStepLayout({ children: <p>workspace form</p> }));
const member = (role: string) => ({
  organization: { id: "org", name: "Acme" },
  membership: { role },
});

describe("workspace step layout", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.session.mockResolvedValue({
      user: { id: "u1", email: "ada@example.com", emailVerified: true },
    });
    mocks.creators.mockReturnValue(null);
    mocks.organizations.mockResolvedValue([]);
    mocks.context.mockResolvedValue(null);
    mocks.target.mockResolvedValue(null);
  });

  it("sends a signed-out visitor to log in", async () => {
    mocks.session.mockResolvedValue(null);
    await expect(render()).rejects.toThrow("redirect:/login");
  });

  it("shows the form to a new account, and to an owner or admin", async () => {
    expect(await render()).toContain("workspace form");
    mocks.context.mockResolvedValue(member("admin"));
    expect(await render()).toContain("workspace form");
  });

  it("moves an invited member past it when the organisation has a project", async () => {
    mocks.context.mockResolvedValue(member("member"));
    mocks.target.mockResolvedValue({ project: { id: "p1" } });
    await expect(render()).rejects.toThrow("redirect:/onboarding/model");
  });

  it("tells an invited member with no project yet who to ask", async () => {
    mocks.context.mockResolvedValue(member("member"));
    const html = await render();
    expect(html).not.toContain("workspace form");
    expect(html).toContain("owner or admin");
  });

  describe("on an instance that limits who creates organisations", () => {
    it("shows the form to someone listed", async () => {
      mocks.creators.mockReturnValue(["ada@example.com"]);
      expect(await render()).toContain("workspace form");
    });

    it("tells anyone else who to ask, instead of the form", async () => {
      mocks.creators.mockReturnValue(["bob@example.com"]);
      const html = await render();
      expect(html).not.toContain("workspace form");
      expect(html).toContain("ada@example.com");
      expect(html).toContain("ask whoever runs it");
      expect(html).not.toContain("verified");
    });

    it("says when the address isn't verified, without saying whether it is listed", async () => {
      mocks.session.mockResolvedValue({
        user: { id: "u1", email: "ada@example.com", emailVerified: false },
      });
      mocks.creators.mockReturnValue(["ada@example.com"]);
      const listed = await render();
      expect(listed).toContain("verified");
      mocks.creators.mockReturnValue([]);
      expect(await render()).toBe(listed);
    });

    it("lets a member with no organisation active open theirs", async () => {
      mocks.creators.mockReturnValue([]);
      mocks.organizations.mockResolvedValue([{ id: "org" }]);
      expect(await render()).toContain("workspace form");
    });

    it("changes nothing for an invited member", async () => {
      mocks.creators.mockReturnValue([]);
      mocks.context.mockResolvedValue(member("member"));
      mocks.target.mockResolvedValue({ project: { id: "p1" } });
      await expect(render()).rejects.toThrow("redirect:/onboarding/model");
    });
  });
});

import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

const mocks = vi.hoisted(() => ({
  session: vi.fn(),
  context: vi.fn(),
  target: vi.fn(),
  redirect: vi.fn((to: string) => {
    throw new Error(`redirect:${to}`);
  }),
}));

vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("next/navigation", () => ({ redirect: mocks.redirect, usePathname: () => "" }));
vi.mock("@/auth", () => ({ auth: { api: { getSession: mocks.session } } }));
vi.mock("@/lib/organizations/request-context", () => ({ getOrganizationContext: mocks.context }));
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
    mocks.session.mockResolvedValue({ user: { id: "u1" } });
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
});

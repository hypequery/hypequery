import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  context: vi.fn(),
  target: vi.fn(),
  managedBy: vi.fn(),
  redirect: vi.fn((to: string) => {
    throw new Error(`redirect:${to}`);
  }),
}));

vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("next/navigation", () => ({ redirect: mocks.redirect }));
vi.mock("@/lib/organizations/request-context", () => ({ getOrganizationContext: mocks.context }));
vi.mock("@/lib/projects/provisioning", () => ({ getDefaultDeploymentTarget: mocks.target }));
vi.mock("@/lib/semantic-draft/draft/store", () => ({ readManagedBy: mocks.managedBy }));

import OnboardingModelPage from "./page";

const destination = async () => {
  try {
    await OnboardingModelPage();
    return null;
  } catch (error) {
    return (error as Error).message.replace("redirect:", "");
  }
};

describe("onboarding model step (decision 0020 §7)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.context.mockResolvedValue({ organization: { id: "org" }, membership: { role: "admin" } });
    mocks.target.mockResolvedValue({ project: { id: "project" } });
  });

  it("goes straight to the assistant without asking code or UI", async () => {
    mocks.managedBy.mockResolvedValue(null);
    expect(await destination()).toBe("/chat");
    mocks.managedBy.mockResolvedValue("chat");
    expect(await destination()).toBe("/chat");
  });

  it("shows the overview of a project already deployed from code", async () => {
    mocks.managedBy.mockResolvedValue("code");
    expect(await destination()).toBe("/datasets");
  });

  it("sends members who can't publish to the overview", async () => {
    mocks.context.mockResolvedValue({
      organization: { id: "org" },
      membership: { role: "viewer" },
    });
    expect(await destination()).toBe("/datasets");
  });

  it("sends an organisation with no project to the project step, even for members who can't publish", async () => {
    mocks.target.mockResolvedValue(null);
    expect(await destination()).toBe("/onboarding/organisation");
    mocks.context.mockResolvedValue({
      organization: { id: "org" },
      membership: { role: "viewer" },
    });
    expect(await destination()).toBe("/onboarding/organisation");
    expect(mocks.managedBy).not.toHaveBeenCalled();
  });

  it("sends a member with no organisation to the organisation step", async () => {
    mocks.context.mockResolvedValue(null);
    expect(await destination()).toBe("/onboarding/organisation");
  });
});

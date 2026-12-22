import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  session: vi.fn(),
  context: vi.fn(),
  available: vi.fn(),
}));
vi.mock("@/lib/organizations/request-context", () => ({
  getRequestSession: mocks.session,
  getOrganizationContext: mocks.context,
}));
vi.mock("@/lib/onboarding/workspace", () => ({ isWorkspaceSlugAvailable: mocks.available }));

import { GET } from "./route";

const check = async (slug: string) => {
  const response = await GET(new Request(`https://cloud.test/api/onboarding/slug?slug=${slug}`));
  return { status: response.status, body: await response.json() };
};

describe("GET /api/onboarding/slug", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.session.mockResolvedValue({ user: { id: "u1" } });
    mocks.context.mockResolvedValue(null);
    mocks.available.mockResolvedValue(true);
  });

  it("needs a session", async () => {
    mocks.session.mockResolvedValue(null);
    expect((await check("acme")).status).toBe(401);
  });

  it("answers a malformed or reserved slug without a lookup", async () => {
    expect((await check("Acme")).body).toEqual({
      available: false,
      error: "Use lowercase letters, numbers and single hyphens.",
    });
    expect((await check("www")).body).toEqual({ available: false, error: "That URL is reserved." });
    expect(mocks.available).not.toHaveBeenCalled();
  });

  it("reports a free or taken slug, excluding the member's own organisation", async () => {
    expect((await check("acme")).body).toEqual({ available: true });
    expect(mocks.available).toHaveBeenLastCalledWith("acme", undefined);

    mocks.context.mockResolvedValue({ organization: { id: "org1" } });
    mocks.available.mockResolvedValue(false);
    expect((await check("acme")).body).toEqual({ available: false, error: "That URL is taken." });
    expect(mocks.available).toHaveBeenLastCalledWith("acme", "org1");
  });
});

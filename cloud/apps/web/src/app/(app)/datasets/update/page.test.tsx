import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({
  context: vi.fn(),
  target: vi.fn(),
  draft: vi.fn(),
  initial: vi.fn(),
}));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("next/navigation", () => ({
  redirect: (href: string) => {
    throw new Error(`redirect:${href}`);
  },
}));
vi.mock("@/lib/organizations/request-context", () => ({ getOrganizationContext: mocks.context }));
vi.mock("@/lib/projects/provisioning", () => ({ getDefaultDeploymentTarget: mocks.target }));
vi.mock("@/lib/datasets/overview", () => ({ getWorkspaceDraft: mocks.draft }));
vi.mock("@/lib/deployments/draft-page-data", () => ({ loadDraftUpdatePage: mocks.initial }));
vi.mock("@/components/semantic-draft/review/draft-update-review", () => ({
  DraftUpdateReview: ({ draftId, initial }: { draftId: string; initial?: { error?: string } }) => (
    <div data-update={draftId} data-initial={initial?.error} />
  ),
}));
vi.mock("@/components/deployments/code-draft-update", () => ({
  CodeDraftUpdate: ({ draftId }: { draftId: string }) => <div data-code-update={draftId} />,
}));
import Page from "./page";

describe("draft update page access", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.target.mockResolvedValue({
      project: { id: "project" },
      target: { project: "org:analytics", environment: "production" },
    });
    mocks.initial.mockResolvedValue({ error: "loaded on the server" });
    mocks.draft.mockResolvedValue({ id: "draft-a", source: "chat" });
  });
  it.each(["owner", "admin", "member", "analyst"])(
    "enforces page access for %s before reading any draft",
    async (role) => {
      mocks.context.mockResolvedValue({
        organization: { id: "org" },
        membership: { role },
        session: { user: { id: "user" } },
      });
      const html = renderToStaticMarkup(
        await Page({ searchParams: Promise.resolve({ draft: "draft-a" }) }),
      );
      if (role === "analyst") {
        expect(html).not.toContain("data-update");
        expect(mocks.target).not.toHaveBeenCalled();
        expect(mocks.draft).not.toHaveBeenCalled();
        expect(mocks.initial).not.toHaveBeenCalled();
      } else {
        // Loaded with the page, so it opens without a second loading state.
        expect(html).toContain('data-update="draft-a" data-initial="loaded on the server"');
        expect(mocks.initial).toHaveBeenCalledWith(
          { organizationId: "org", userId: "user" },
          "draft-a",
        );
      }
    },
  );
  it("keeps code drafts out of the app merge editor", async () => {
    mocks.context.mockResolvedValue({
      organization: { id: "org" },
      membership: { role: "owner" },
      session: { user: { id: "user" } },
    });
    mocks.draft.mockResolvedValue({ id: "draft-a", source: "code" });
    const html = renderToStaticMarkup(
      await Page({ searchParams: Promise.resolve({ draft: "draft-a" }) }),
    );
    expect(html).toContain('data-code-update="draft-a"');
    expect(html).not.toContain("data-update");
  });
  it("redirects unsigned users before reading target or draft data", async () => {
    mocks.context.mockResolvedValue(null);
    await expect(Page({ searchParams: Promise.resolve({ draft: "draft-a" }) })).rejects.toThrow(
      "redirect:/login",
    );
    expect(mocks.target).not.toHaveBeenCalled();
  });
});

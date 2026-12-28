// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { toast } from "sonner";
vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn() } }));
import { cleanup, fireEvent, render, screen, within, waitFor } from "@testing-library/react";
vi.mock("next/navigation", () => ({
  usePathname: () => "/datasets/review",
  useSearchParams: () => new URLSearchParams("draft=draft-id"),
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));
vi.mock("next/link", () => ({
  default: ({ children, ...props }: React.ComponentProps<"a">) => <a {...props}>{children}</a>,
}));
vi.mock("@/components/app/connect-dialog", () => ({ ConnectDialog: () => null }));
vi.mock("@/components/app/workspace-account-menu", () => ({ WorkspaceAccountMenu: () => null }));
vi.mock("@/components/app/workspace-navigation", () => ({
  WorkspaceNavigation: () => null,
  workspaceNavigation: () => [],
}));
vi.mock("./draft-review-comparison", () => ({ DraftReviewComparison: () => <div>Changes</div> }));
// Consumer impact loads its own history; draft-publish-impact.test covers it.
vi.mock("./draft-consumer-impact", () => ({ DraftConsumerImpact: () => null }));
import { AppShell } from "@/components/app/app-shell";
import { DraftPublishReview } from "./draft-publish-review";
import type { ProvisionedDeploymentTarget } from "@/lib/projects/provisioning";
const working = {
  draftId: "draft-id",
  name: "Sales fix",
  releaseIdentity: "old",
  expectedRevision: "revision",
  canPublish: false,
  canPrepare: true,
  workingChanges: true,
  workingRevision: 3,
  workingIdentity: "working-hash",
  nextVersion: "v2",
  diff: { breaking: false },
};
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});
it("keeps the breadcrumb in the view and actions in the navbar", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      Response.json({
        review: {
          draftId: "draft-id",
          name: "Sales fix",
          releaseIdentity: "release",
          expectedRevision: "revision",
          canPublish: true,
          publishedVersion: "v1",
          nextVersion: "v2",
          diff: { breaking: true },
        },
      }),
    ),
  );
  render(
    <AppShell
      customerOrigin="https://acme-main.customers.example.com"
      deploymentTargets={[
        {
          project: { id: "project", name: "Analytics" },
        } as ProvisionedDeploymentTarget,
      ]}
      selectedProjectId="project"
      userEmail="test@example.com"
      role="owner"
      managedBy="chat"
      drafts={[]}
      published
    >
      <DraftPublishReview draftId="draft-id" />
    </AppShell>,
  );
  await waitFor(() =>
    expect((screen.getByRole("button", { name: "Publish" }) as HTMLButtonElement).disabled).toBe(
      false,
    ),
  );
  expect((screen.getByRole("button", { name: "Publish" }) as HTMLButtonElement).disabled).toBe(
    false,
  );
  expect(screen.queryByRole("checkbox")).toBeNull();
  const navbar = screen.getByRole("banner");
  expect(within(navbar).queryByRole("navigation", { name: "Breadcrumb" })).toBeNull();
  expect(
    within(screen.getByRole("main")).getByRole("navigation", { name: "Breadcrumb" }),
  ).toBeTruthy();
  expect(
    within(screen.getByRole("main")).getByRole("link", { name: "Datasets" }).getAttribute("href"),
  ).toBe("/datasets?draft=draft-id");
  for (const name of ["Publish"]) expect(within(navbar).getByRole("button", { name })).toBeTruthy();
  expect(within(navbar).queryByRole("link", { name: "Test draft" })).toBeNull();
  expect(within(screen.getByRole("main")).queryByRole("button", { name: "Publish" })).toBeNull();
  expect(screen.queryByRole("link", { name: "Back to draft" })).toBeNull();
});

it("opens on the review the page loaded, fetching it again only when refreshed", async () => {
  const fetchMock = vi.fn(async () => Response.json({ error: "Gone." }, { status: 409 }));
  vi.stubGlobal("fetch", fetchMock);
  render(
    <DraftPublishReview
      draftId="draft-id"
      initial={{ error: "The saved draft or Production version could not be verified." }}
    />,
  );
  expect(screen.queryByRole("status", { name: "Loading publication review" })).toBeNull();
  expect(screen.getByRole("alert").textContent).toContain("could not be verified");
  expect(fetchMock).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("Gone."));
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

it("shows review-shaped skeletons while the snapshot loads", () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(() => new Promise(() => {})),
  );
  render(<DraftPublishReview draftId="draft-id" />);
  const loading = screen.getByRole("status", { name: "Loading publication review" });
  expect(loading.getAttribute("aria-busy")).toBe("true");
  expect(loading.querySelectorAll('[data-slot="skeleton"], .hq-sweep').length).toBeGreaterThan(5);
  expect(screen.queryByText("Loading review…")).toBeNull();
  expect(screen.getByRole("navigation", { name: "Breadcrumb" })).toBeTruthy();
});

it("validates the reviewed working identity and refreshes to the publishable snapshot", async () => {
  const fetcher = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ review: working }))
    .mockResolvedValueOnce(Response.json({ releaseIdentity: "new" }))
    .mockResolvedValueOnce(
      Response.json({
        review: {
          ...working,
          releaseIdentity: "new",
          canPublish: true,
          canPrepare: false,
          workingChanges: false,
        },
      }),
    );
  vi.stubGlobal("fetch", fetcher);
  render(<DraftPublishReview draftId="draft-id" />);
  const user = (await import("@testing-library/user-event")).default.setup();
  await waitFor(() =>
    expect((screen.getByRole("button", { name: "Publish" }) as HTMLButtonElement).disabled).toBe(
      false,
    ),
  );
  await user.click(screen.getByRole("button", { name: "Publish" }));
  expect(JSON.parse(fetcher.mock.calls[1]![1]!.body as string)).toEqual({
    expectedRevision: 3,
    expectedDraftIdentity: "working-hash",
  });
  expect(fetcher.mock.calls[1]![0]).toBe("/api/drafts/draft-id/save");
  const dialog = await screen.findByRole("dialog");
  expect(within(dialog).getByRole("heading", { name: "Publish these changes?" })).toBeTruthy();
  expect(
    (within(dialog).getByRole("button", { name: "Publish" }) as HTMLButtonElement).disabled,
  ).toBe(false);
  expect(fetcher).toHaveBeenCalledTimes(3);
  expect(screen.queryByText(/v2/)).toBeNull();
  fetcher.mockResolvedValueOnce(Response.json({ version: { label: "v2" } }));
  await user.click(within(dialog).getByRole("button", { name: "Publish" }));
  expect(fetcher).toHaveBeenCalledTimes(4);
  expect(fetcher.mock.calls[3]![0]).toBe("/api/drafts/draft-id/promote");
  expect(JSON.parse(fetcher.mock.calls[3]![1]!.body as string)).toEqual({
    releaseIdentity: "new",
    expectedRevision: "revision",
  });
  // Router navigation is pending: a completed HTTP request must not unlock the dialog.
  // A plain confirmation: no action button.
  // The API still returns the version; the toast names no number.
  await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Draft published."));
  const submitted = within(dialog).getByRole("button", {
    name: "Publishing…",
  }) as HTMLButtonElement;
  expect(submitted.disabled).toBe(true);
  expect(submitted.getAttribute("aria-busy")).toBe("true");
  expect(within(dialog).queryByRole("button", { name: "Publish" })).toBeNull();
  fireEvent.click(submitted);
  expect(fetcher).toHaveBeenCalledTimes(4);
});

for (const failure of ["validation", "model-moved"] as const) {
  it(`keeps confirmation closed after ${failure} failure`, async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({ review: working }));
    if (failure === "validation")
      fetcher.mockResolvedValueOnce(Response.json({ error: "Validation failed" }, { status: 422 }));
    else
      fetcher
        .mockResolvedValueOnce(Response.json({ releaseIdentity: "new" }))
        .mockResolvedValueOnce(
          Response.json({
            review: {
              ...working,
              canPublish: true,
              canPrepare: false,
              releaseIdentity: "new",
              expectedRevision: "moved",
            },
          }),
        );
    vi.stubGlobal("fetch", fetcher);
    render(<DraftPublishReview draftId="draft-id" />);
    await waitFor(() =>
      expect((screen.getByRole("button", { name: "Publish" }) as HTMLButtonElement).disabled).toBe(
        false,
      ),
    );
    const user = (await import("@testing-library/user-event")).default.setup();
    await user.click(screen.getByRole("button", { name: "Publish" }));
    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(fetcher).toHaveBeenCalledTimes(failure === "validation" ? 2 : 3);
  });
}

it("shows the failed publication check in a toast and keeps retry available", async () => {
  const fetcher = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ review: working }))
    .mockResolvedValueOnce(
      Response.json(
        {
          gates: [
            {
              gate: "copy",
              ok: false,
              issues: [
                {
                  path: "$.datasets[0].measures[1]",
                  message: '\"new_measure\" is missing a description.',
                },
              ],
            },
          ],
        },
        { status: 422 },
      ),
    );
  vi.stubGlobal("fetch", fetcher);
  render(<DraftPublishReview draftId="draft-id" />);
  const user = (await import("@testing-library/user-event")).default.setup();
  await waitFor(() =>
    expect((screen.getByRole("button", { name: "Publish" }) as HTMLButtonElement).disabled).toBe(
      false,
    ),
  );
  await user.click(screen.getByRole("button", { name: "Publish" }));
  await waitFor(() =>
    expect(toast.error).toHaveBeenCalledWith(
      "Couldn’t validate draft",
      expect.objectContaining({
        description: '"new_measure" is missing a description.',
        action: expect.objectContaining({ label: "Refresh review" }),
      }),
    ),
  );
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.queryByRole("dialog")).toBeNull();
  expect((screen.getByRole("button", { name: "Publish" }) as HTMLButtonElement).disabled).toBe(
    false,
  );
});

it("explains a network failure in a toast without opening publication confirmation", async () => {
  vi.stubGlobal(
    "fetch",
    vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ review: working }))
      .mockRejectedValueOnce(new TypeError("Failed to fetch")),
  );
  render(<DraftPublishReview draftId="draft-id" />);
  const user = (await import("@testing-library/user-event")).default.setup();
  await waitFor(() =>
    expect((screen.getByRole("button", { name: "Publish" }) as HTMLButtonElement).disabled).toBe(
      false,
    ),
  );
  await user.click(screen.getByRole("button", { name: "Publish" }));
  await waitFor(() =>
    expect(toast.error).toHaveBeenCalledWith(
      "Couldn’t validate draft",
      expect.objectContaining({
        description: "Could not connect. Check your internet connection and try again.",
      }),
    ),
  );
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("closes a failed publication and allows the user to try again", async () => {
  const fetcher = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(
      Response.json({ review: { ...working, canPrepare: false, canPublish: true } }),
    )
    .mockResolvedValueOnce(
      Response.json({ error: "Production changed. Refresh the review." }, { status: 409 }),
    );
  vi.stubGlobal("fetch", fetcher);
  render(<DraftPublishReview draftId="draft-id" />);
  const user = (await import("@testing-library/user-event")).default.setup();
  await waitFor(() =>
    expect((screen.getByRole("button", { name: "Publish" }) as HTMLButtonElement).disabled).toBe(
      false,
    ),
  );
  await user.click(screen.getByRole("button", { name: "Publish" }));
  const dialog = await screen.findByRole("dialog");
  await user.click(within(dialog).getByRole("button", { name: "Publish" }));
  await waitFor(() =>
    expect(toast.error).toHaveBeenCalledWith(
      "Couldn’t publish draft",
      expect.objectContaining({ description: "Production changed. Refresh the review." }),
    ),
  );
  expect(screen.queryByRole("dialog")).toBeNull();
  expect((screen.getByRole("button", { name: "Publish" }) as HTMLButtonElement).disabled).toBe(
    false,
  );
  expect(fetcher).toHaveBeenCalledTimes(2);
});

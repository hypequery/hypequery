// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within, waitFor } from "@testing-library/react";
const navigation = vi.hoisted(() => ({ push: vi.fn(), refresh: vi.fn() }));
vi.mock("next/navigation", () => ({
  usePathname: () => "/datasets/update",
  useSearchParams: () => new URLSearchParams("draft=draft-id"),
  useRouter: () => navigation,
}));
vi.mock("next/link", () => ({
  default: ({ children, ...props }: React.ComponentProps<"a">) => <a {...props}>{children}</a>,
}));
vi.mock("@/components/app/connect-dialog", () => ({ ConnectDialog: () => null }));
vi.mock("@/components/app/published-draft-switcher", () => ({
  PublishedDraftSwitcher: () => null,
}));
vi.mock("@/components/app/workspace-account-menu", () => ({ WorkspaceAccountMenu: () => null }));
vi.mock("@/components/app/workspace-navigation", () => ({
  WorkspaceNavigation: () => null,
  workspaceNavigation: () => [],
}));
import { AppShell } from "@/components/app/app-shell";
import type { ProvisionedDeploymentTarget } from "@/lib/projects/provisioning";
import { DraftReviewLoading } from "./draft-review-loading";
import { DraftUpdateReview } from "./draft-update-review";
const conflict = {
  id: '["datasets","orders","description"]',
  path: ["datasets", "orders", "description"],
  base: { present: true, value: "Base" },
  draft: { present: true, value: "Mine" },
  published: { present: true, value: "Theirs" },
};
const update = {
  draftId: "draft-id",
  name: "Sales",
  workingRevision: 7,
  baseRevision: "a".repeat(64),
  publishedRevision: "b".repeat(64),
  latestReleaseIdentity: null,
  conflicts: [conflict],
  gates: [],
  canApply: false,
};
function page() {
  return render(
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
      <DraftUpdateReview draftId="draft-id" />
    </AppShell>,
  );
}
const disabled = (name: string) =>
  (screen.getByRole("button", { name }) as HTMLButtonElement).disabled;
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});
it("keeps breadcrumbs in the view, actions in the navbar and skeletons while loading", () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(() => new Promise(() => {})),
  );
  page();
  expect(
    within(screen.getByRole("banner")).getByRole("button", { name: "Apply update" }),
  ).toBeTruthy();
  expect(
    within(screen.getByRole("banner")).queryByRole("navigation", { name: "Breadcrumb" }),
  ).toBeNull();
  const breadcrumb = within(screen.getByRole("main")).getByRole("navigation", {
    name: "Breadcrumb",
  });
  expect(within(breadcrumb).getByRole("link", { name: "Datasets" }).getAttribute("href")).toBe(
    "/datasets?draft=draft-id",
  );
  expect(
    within(breadcrumb).getByRole("link", { name: "Review & publish" }).getAttribute("href"),
  ).toBe("/datasets/review?draft=draft-id");
  expect(within(breadcrumb).getByRole("heading", { name: "Review conflicts" })).toBeTruthy();
  const loading = screen.getByRole("status", { name: "Loading draft update" });
  expect(loading.querySelectorAll('[data-slot="skeleton"], .hq-sweep').length).toBeGreaterThan(4);
  expect(screen.queryByRole("button", { name: "Reload update" })).toBeNull();
});
it("invalidates validated choices when a user changes sides and applies only exact pins", async () => {
  const fetcher = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ update }))
    .mockResolvedValueOnce(Response.json({ update: { ...update, canApply: true } }))
    .mockResolvedValueOnce(Response.json({ update: { ...update, canApply: true } }))
    .mockResolvedValueOnce(Response.json({ draft: { id: "draft-id" } }));
  vi.stubGlobal("fetch", fetcher);
  page();
  await screen.findByRole("radio", { name: /Keep draft/ });
  expect(disabled("Apply update")).toBe(true);
  fireEvent.click(screen.getByRole("radio", { name: /Keep draft/ }));
  fireEvent.click(screen.getByRole("button", { name: "Validate choices" }));
  await waitFor(() => expect(disabled("Apply update")).toBe(false));
  fireEvent.click(screen.getByRole("radio", { name: /Use Production/ }));
  expect(disabled("Apply update")).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "Validate choices" }));
  await waitFor(() => expect(disabled("Apply update")).toBe(false));
  fireEvent.click(screen.getByRole("button", { name: "Apply update" }));
  await waitFor(() =>
    expect(navigation.push).toHaveBeenCalledWith("/datasets/review?draft=draft-id"),
  );
  const sent = JSON.parse(String(fetcher.mock.calls[3]![1]!.body));
  expect(sent).toMatchObject({
    action: "apply",
    expectedRevision: 7,
    expectedPublishedRevision: update.publishedRevision,
    resolutions: { [conflict.id]: "published" },
  });
  expect(sent).not.toHaveProperty("contract");
});
it("opens on the update the page loaded, then refreshes the shell with the push after applying", async () => {
  const fetcher = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ update: { ...update, canApply: true } }))
    .mockResolvedValueOnce(Response.json({ draft: { id: "draft-id" } }));
  vi.stubGlobal("fetch", fetcher);
  const refreshes = vi.fn();
  window.addEventListener("hypequery:drafts-refresh", refreshes);
  render(<DraftUpdateReview draftId="draft-id" initial={{ update: update as never }} />);
  expect(screen.queryByRole("status", { name: "Loading draft update" })).toBeNull();
  expect(fetcher).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("radio", { name: /Keep draft/ }));
  fireEvent.click(screen.getByRole("button", { name: "Validate choices" }));
  await waitFor(() => expect(disabled("Apply update")).toBe(false));
  fireEvent.click(screen.getByRole("button", { name: "Apply update" }));
  await waitFor(() => expect(navigation.refresh).toHaveBeenCalled());
  expect(navigation.push).toHaveBeenCalledWith("/datasets/review?draft=draft-id");
  // One mechanism: the refresh re-renders the shell's drafts, so no event as well.
  expect(refreshes).not.toHaveBeenCalled();
  window.removeEventListener("hypequery:drafts-refresh", refreshes);
});
it("refuses a stale apply without retries and clears choices on explicit refresh", async () => {
  const fetcher = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ update }))
    .mockResolvedValueOnce(Response.json({ update: { ...update, canApply: true } }))
    .mockResolvedValueOnce(Response.json({ error: "Production changed" }, { status: 409 }))
    .mockResolvedValueOnce(Response.json({ update }));
  vi.stubGlobal("fetch", fetcher);
  page();
  await screen.findByRole("radio", { name: /Keep draft/ });
  fireEvent.click(screen.getByRole("radio", { name: /Keep draft/ }));
  fireEvent.click(screen.getByRole("button", { name: "Validate choices" }));
  await waitFor(() => expect(disabled("Apply update")).toBe(false));
  fireEvent.click(screen.getByRole("button", { name: "Apply update" }));
  expect((await screen.findByRole("alert")).textContent).toContain("Production changed");
  expect(fetcher).toHaveBeenCalledTimes(3);
  expect(navigation.push).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(4));
  expect((screen.getByRole("radio", { name: /Keep draft/ }) as HTMLInputElement).checked).toBe(
    false,
  );
  expect(disabled("Apply update")).toBe(true);
});

it.each([false, true])(
  "preserves route breadcrumbs and the selected draft during loading (conflicts=%s)",
  (conflicts) => {
    render(<DraftReviewLoading conflicts={conflicts} />);
    const breadcrumb = screen.getByRole("navigation", { name: "Breadcrumb" });
    expect(within(breadcrumb).getByRole("link", { name: "Datasets" }).getAttribute("href")).toBe(
      "/datasets?draft=draft-id",
    );
    expect(
      within(breadcrumb).getByRole("heading", {
        name: conflicts ? "Review conflicts" : "Review & publish",
      }),
    ).toBeTruthy();
    if (conflicts)
      expect(
        within(breadcrumb).getByRole("link", { name: "Review & publish" }).getAttribute("href"),
      ).toBe("/datasets/review?draft=draft-id");
    expect(
      screen
        .getByRole("status", {
          name: conflicts ? "Loading draft update" : "Loading publication review",
        })
        .getAttribute("aria-busy"),
    ).toBe("true");
  },
);

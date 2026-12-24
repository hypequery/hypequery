// @vitest-environment jsdom
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {}, push: () => {} }) }));
vi.mock("next/link", () => ({
  default: ({ children, ...props }: React.ComponentProps<"a">) => <a {...props}>{children}</a>,
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import type { DraftSummary } from "@/lib/deployments/drafts";
import { DraftsTable } from "./drafts-table";

beforeAll(() => {
  HTMLElement.prototype.hasPointerCapture = () => false;
  HTMLElement.prototype.scrollIntoView = () => {};
});
afterEach(cleanup);

const draft: DraftSummary = {
  id: "11111111-1111-4111-8111-111111111111",
  name: "checkout-v2",
  source: "chat",
  latestReleaseIdentity: "a".repeat(64),
  updatedAt: "2026-10-10T09:00:00.000Z",
  state: "ready",
  status: "ready",
  stagingUrl: "/api/gateway/acme:analytics/draft/11111111-1111-4111-8111-111111111111",
  // Production has been published; the first-publish rules are tested below.
  currentRevision: "c".repeat(64),
  baseRevision: null,
  releaseIsLive: false,
  wasActive: false,
  stale: false,
  createdByUserId: "user-id",
};

async function menuItems(name = "checkout-v2") {
  await userEvent.setup().click(screen.getByRole("button", { name: `More actions for ${name}` }));
  return within(await screen.findByRole("menu"))
    .getAllByRole("menuitem")
    .map((item) => item.textContent);
}

describe("DraftsTable", () => {
  it("shows name, source, activity and status, with Review & publish first", async () => {
    render(<DraftsTable drafts={[draft]} canManage canDeleteAny />);
    for (const text of ["checkout-v2", "Chat"]) expect(screen.getByText(text)).toBeTruthy();
    // The status badge renders twice: in its column and, for phones, under the name.
    expect(screen.getAllByText("Ready to review")).toHaveLength(2);
    expect(screen.getAllByText(/10 Oct 2026/).length).toBeGreaterThan(0);
    expect(screen.getByRole("link", { name: "Review & publish" }).getAttribute("href")).toBe(
      `/datasets/review?draft=${draft.id}`,
    );
    expect(await menuItems()).toEqual(["Open", "Copy staging URL", "Rename", "Delete"]);
  });

  it("marks a stale draft as behind Published and leads with Update & review", () => {
    render(
      <DraftsTable drafts={[{ ...draft, stale: true, state: "behind" }]} canManage canDeleteAny />,
    );
    expect(screen.getAllByText("Behind Published").length).toBeGreaterThan(0);
    expect(screen.getByRole("link", { name: "Update & review" })).toBeTruthy();
  });

  it("offers Developers delete only on their own drafts", async () => {
    const { unmount } = render(<DraftsTable drafts={[draft]} canManage userId="user-id" />);
    expect(await menuItems()).toContain("Delete");
    unmount();
    render(<DraftsTable drafts={[draft]} canManage userId="someone-else" />);
    expect(await menuItems()).not.toContain("Delete");
    expect(screen.getByRole("link", { name: "Review & publish" })).toBeTruthy();
  });

  it("leads with Open and keeps only the staging URL without publish capability", async () => {
    render(<DraftsTable drafts={[draft]} canManage={false} />);
    expect(screen.queryByRole("link", { name: "Review & publish" })).toBeNull();
    expect(screen.getByRole("link", { name: "Open" })).toBeTruthy();
    expect(await menuItems()).toEqual(["Copy staging URL"]);
  });

  it("shows Live and keeps archived drafts' View archive and Reopen", async () => {
    const { unmount } = render(
      <DraftsTable drafts={[{ ...draft, state: "live", status: "live" }]} canManage />,
    );
    expect(screen.getAllByText("Live").length).toBeGreaterThan(0);
    // A live draft has nothing to publish, so it leads with Open.
    expect(screen.queryByRole("link", { name: "Update & review" })).toBeNull();
    expect(screen.getByRole("link", { name: "Open" })).toBeTruthy();
    unmount();
    render(
      <DraftsTable
        drafts={[]}
        archivedDrafts={[{ ...draft, archivedAt: "2026-10-11T09:00:00.000Z", state: "archived" }]}
        canManage
        canDeleteAny
      />,
    );
    await userEvent.setup().click(screen.getByRole("tab", { name: "Archived drafts (1)" }));
    expect(screen.getAllByText("Archived").length).toBeGreaterThan(0);
    expect(screen.getByRole("button", { name: "Reopen" })).toBeTruthy();
    expect(await menuItems()).toEqual(["View archive", "Delete"]);
  });

  it("keeps Review after a partial publish left held measures unpublished, and won't delete a live release", async () => {
    render(
      <DraftsTable
        drafts={[{ ...draft, state: "changes", releaseIsLive: true }]}
        canManage
        canDeleteAny
      />,
    );
    expect(screen.getAllByText("Unpublished changes").length).toBeGreaterThan(0);
    expect(screen.queryByRole("link", { name: "Open" })).toBeNull();
    expect(await menuItems()).not.toContain("Delete");
  });

  it("keeps the working copy from being renamed or deleted before the first publish", async () => {
    const { unmount } = render(
      <DraftsTable drafts={[{ ...draft, currentRevision: null }]} canManage canDeleteAny />,
    );
    expect(await menuItems()).toEqual(["Open", "Copy staging URL"]);
    unmount();
    render(
      <DraftsTable
        drafts={[{ ...draft, currentRevision: null, state: "unsaved", status: "unsaved" }]}
        canManage
        canDeleteAny
      />,
    );
    expect(screen.queryByRole("button", { name: "More actions for checkout-v2" })).toBeNull();
    expect(screen.getByRole("link", { name: "Open" })).toBeTruthy();
  });

  it("keeps code drafts manageable before the first publish", async () => {
    render(
      <DraftsTable
        drafts={[{ ...draft, source: "code", currentRevision: null }]}
        canManage
        canDeleteAny
      />,
    );
    expect(await menuItems()).toContain("Delete");
  });

  it("hides Last activity and Status at phone width but keeps both with the draft", () => {
    render(<DraftsTable drafts={[draft]} canManage />);
    for (const name of ["Last activity", "Status"])
      expect(screen.getByRole("columnheader", { name }).className).toContain("hidden");
    expect(screen.getByRole("columnheader", { name: "Actions" }).className).not.toContain("hidden");
  });
});

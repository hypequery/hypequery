// @vitest-environment jsdom
import { renderToStaticMarkup } from "react-dom/server";
import { Suspense, use, useState, type ReactNode } from "react";
import { act, cleanup, fireEvent, render as mount, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { WorkspaceDraftOption } from "./workspace-selection";

const mocks = vi.hoisted(() => ({ push: vi.fn(), pathname: "/datasets" }));
vi.mock("next/navigation", () => ({
  usePathname: () => mocks.pathname,
  useRouter: () => ({ push: mocks.push }),
}));
afterEach(() => {
  cleanup();
  mocks.push.mockReset();
  mocks.pathname = "/datasets";
});
vi.mock("@/components/ui/popover", () => ({
  Popover: ({ children }: { children: ReactNode }) => children,
  PopoverTrigger: ({ children }: { children: ReactNode }) => children,
  PopoverContent: ({ children }: { children: ReactNode }) => children,
}));
import { PublishedDraftSwitcher, recentDrafts } from "./published-draft-switcher";

function render(source: "chat" | "code", canManage = true, saved = true, stale = false) {
  const draft: WorkspaceDraftOption = {
    id: "draft-one",
    name: "Revenue",
    source,
    latestReleaseIdentity: saved ? "a".repeat(64) : null,
    currentRevision: "b".repeat(64),
    stale,
  };
  return renderToStaticMarkup(
    <PublishedDraftSwitcher
      selectedDraftId={draft.id}
      drafts={[draft]}
      published
      canCreate={false}
      canManage={canManage}
    />,
  );
}

describe("draft publication entry point", () => {
  it.each(["chat", "code"] as const)("offers the review workflow for %s drafts", (source) => {
    const html = render(source);
    expect(html).toContain("Review &amp; publish");
    expect(html).toContain('href="/datasets/review?draft=draft-one"');
    expect(html).not.toMatch(/>Promote</);
    expect(html).not.toContain("Promote draft");
  });
  it("offers update for stale the app's drafts, including ones without a saved staging model", () => {
    const html = render("chat", true, false, true);
    expect(html).toContain('href="/datasets/update?draft=draft-one"');
    expect(html).toContain("Update draft");
    expect(html).not.toContain("Review &amp; publish");
    expect(render("code", true, true, true)).toContain("/datasets/update?draft=");
    expect(render("chat", false, false, true)).not.toContain("/datasets/update?draft=");
  });
  it("keeps publication out of the switcher for roles that cannot publish", () => {
    expect(render("code", false)).not.toContain("Review &amp; publish");
  });
  it("says there's nothing to publish until the draft has a saved release", () => {
    const html = render("chat", true, false);
    expect(html).toContain("Nothing to publish yet.");
    expect(html).not.toContain("Review &amp; publish");
  });
  it("offers Edit draft only away from the chat and Data Model it would open", () => {
    for (const pathname of ["/chat", "/datasets"]) {
      mocks.pathname = pathname;
      expect(render("chat")).not.toContain("Edit draft");
    }
    mocks.pathname = "/settings/keys";
    expect(render("chat")).toContain('href="/chat?draft=draft-one"');
    expect(render("chat")).toContain("Edit draft");
    expect(render("code")).not.toContain("Edit draft");
  });
});

describe("recent drafts in the switcher", () => {
  const drafts = Array.from({ length: 8 }, (_, i) => ({
    id: `d${i}`,
    updatedAt: new Date(Date.UTC(2026, 9, 1 + i)).toISOString(),
  }));
  it("shows the five most recently updated drafts and counts the rest", () => {
    const { recent, hidden } = recentDrafts(drafts, null);
    expect(recent.map((draft) => draft.id)).toEqual(["d7", "d6", "d5", "d4", "d3"]);
    expect(hidden).toBe(3);
  });
  it("keeps the selected draft visible when it is older than the limit", () => {
    const { recent, hidden } = recentDrafts(drafts, "d0");
    expect(recent.map((draft) => draft.id)).toEqual(["d7", "d6", "d5", "d4", "d0"]);
    expect(hidden).toBe(3);
  });
  it("links to Deployments for the hidden drafts", () => {
    const options: WorkspaceDraftOption[] = drafts.map((draft) => ({
      ...draft,
      name: draft.id,
      source: "chat",
    }));
    const html = renderToStaticMarkup(
      <PublishedDraftSwitcher
        selectedDraftId={null}
        drafts={options}
        published
        canCreate={false}
      />,
    );
    expect(html).toContain("3 more drafts in Deployments");
    expect(html).not.toContain(">d0<");
  });
});

describe("before the first publish", () => {
  const option = (id: string, day: number): WorkspaceDraftOption => ({
    id,
    name: id,
    source: "chat",
    updatedAt: new Date(Date.UTC(2026, 10, day)).toISOString(),
  });
  const drafts = [option("jolly-marten-96", 2), option("keen-marten-28", 1)];
  const renderSwitcher = (published: boolean, selectedDraftId: string | null) =>
    renderToStaticMarkup(
      <PublishedDraftSwitcher
        selectedDraftId={selectedDraftId}
        drafts={drafts}
        published={published}
        canCreate
        canManage
      />,
    );

  it("shows only the working copy in use, with no New draft", () => {
    const html = renderSwitcher(false, "keen-marten-28");
    expect(html).toContain("Working copy");
    expect(html).not.toMatch(/>Drafts</);
    // The generated name is storage only: nobody chose it.
    expect(html).not.toContain(">keen-marten-28<");
    expect(html).not.toContain(">jolly-marten-96<");
    expect(html).toContain(">Draft<");
    expect(html).toContain("Open now");
    expect(html).not.toContain("New draft");
    expect(html).toContain(">Deployments<");
  });

  it("offers the latest working copy when none is open", () => {
    const html = renderSwitcher(false, null);
    expect(html).toContain(">Working copy<");
    expect(html).not.toContain(">jolly-marten-96<");
    expect(html).not.toContain(">keen-marten-28<");
    expect(html).not.toContain("New draft");
  });

  it("keeps a code project's drafts listed before its first deploy is published", () => {
    const html = renderToStaticMarkup(
      <PublishedDraftSwitcher
        selectedDraftId={null}
        drafts={[
          { ...option("deploy-a", 2), source: "code" },
          { ...option("deploy-b", 1), source: "code" },
        ]}
        published={false}
        canCreate={false}
      />,
    );
    expect(html).toMatch(/>Drafts</);
    expect(html).toContain(">deploy-b<");
  });

  it("brings back the drafts list and New draft after publishing", () => {
    const html = renderSwitcher(true, "keen-marten-28");
    expect(html).toMatch(/>Drafts</);
    expect(html).toContain(">jolly-marten-96<");
    expect(html).toContain("New draft");
  });
});

describe("switching between Production and drafts", () => {
  const drafts: WorkspaceDraftOption[] = [
    { id: "draft-one", name: "Revenue", source: "code" },
    { id: "draft-two", name: "Churn", source: "code" },
  ];
  const never = new Promise<never>(() => {});
  function Arriving() {
    use(never);
    return null;
  }
  // A navigation that has not arrived yet: the next page suspends inside the open one.
  function Workspace() {
    const [href, setHref] = useState<string | null>(null);
    mocks.push.mockImplementation(setHref);
    return (
      <>
        <PublishedDraftSwitcher
          selectedDraftId={null}
          drafts={drafts}
          published
          canCreate={false}
        />
        {href ? <Arriving /> : null}
      </>
    );
  }

  it("names the chosen draft and stays busy until its page arrives", async () => {
    mount(
      <Suspense fallback={null}>
        <Workspace />
      </Suspense>,
    );
    const trigger = screen.getByRole("button", { name: "Select Production or draft" });
    expect(trigger.textContent).toContain("Production");
    await act(async () => fireEvent.click(screen.getByRole("button", { name: /Churn/ })));
    expect(mocks.push).toHaveBeenCalledWith("/datasets?draft=draft-two");
    expect(trigger.getAttribute("aria-busy")).toBe("true");
    expect((trigger as HTMLButtonElement).disabled).toBe(true);
    expect(trigger.textContent).toContain("Churn");
    expect(trigger.textContent).not.toContain("Production");
  });
});

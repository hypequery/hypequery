// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { TooltipProvider } from "@/components/ui/tooltip";
import { WorkspaceNavigation, workspaceNavigation } from "./workspace-navigation";
afterEach(cleanup);
describe("workspace navigation before first publish", () => {
  it("keeps APIs and Logs focusable for help but removes their navigation links", () => {
    render(
      <TooltipProvider>
        <WorkspaceNavigation pathname="/chat" items={workspaceNavigation(true, true, false)} />
      </TooltipProvider>,
    );
    expect(screen.queryByRole("link", { name: "APIs" })).toBeNull();
    expect(screen.queryByRole("link", { name: "Logs" })).toBeNull();
    expect(screen.getByLabelText("APIs").getAttribute("aria-disabled")).toBe("true");
    expect(screen.getByLabelText("Logs").getAttribute("tabindex")).toBe("0");
    expect(screen.getByRole("link", { name: "Chat" })).toBeTruthy();
  });
  it("disables Deployments during onboarding but keeps it at the foot of the rail", () => {
    render(
      <TooltipProvider>
        <WorkspaceNavigation pathname="/chat" items={workspaceNavigation(true, true, false)} />
      </TooltipProvider>,
    );
    expect(screen.queryByRole("link", { name: "Deployments" })).toBeNull();
    const deployments = screen.getByLabelText("Deployments");
    expect(deployments.getAttribute("aria-disabled")).toBe("true");
    expect(deployments.className).toContain("mt-auto");
  });
  it("disables Dashboards for members without chat until the first version is published", () => {
    render(
      <TooltipProvider>
        <WorkspaceNavigation pathname="/datasets" items={workspaceNavigation(true, false, false)} />
      </TooltipProvider>,
    );
    expect(screen.queryByRole("link", { name: "Dashboards" })).toBeNull();
    expect(screen.getByLabelText("Dashboards").getAttribute("aria-disabled")).toBe("true");
  });
  it("enables APIs and Logs after publishing, even when a draft is selected", () => {
    render(
      <TooltipProvider>
        <WorkspaceNavigation
          pathname="/datasets"
          items={workspaceNavigation(true, false, true)}
          selectedDraftId="draft-a"
        />
      </TooltipProvider>,
    );
    expect(screen.getByRole("link", { name: "APIs" }).getAttribute("href")).toBe(
      "/apis?draft=draft-a",
    );
    expect(screen.getByRole("link", { name: "Logs" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Deployments" })).toBeTruthy();
    // Dashboards always run on Published, so the draft does not follow.
    expect(screen.getByRole("link", { name: "Dashboards" }).getAttribute("href")).toBe(
      "/dashboards",
    );
  });
  it("opens Settings on its first page and stays lit on every section", () => {
    render(
      <TooltipProvider>
        <WorkspaceNavigation
          pathname="/settings/members"
          items={workspaceNavigation(true, true, true)}
        />
      </TooltipProvider>,
    );
    const settings = screen.getByRole("link", { name: "Settings" });
    expect(settings.getAttribute("href")).toBe("/settings/projects");
    expect(settings.getAttribute("aria-current")).toBe("page");
  });
  it("keeps Dashboards inside Chat, and in Chat's place for members who can't chat", () => {
    // Settings sits at the foot of the rail; a role with no workspace (Analyst) has no rail.
    expect(workspaceNavigation(false, false)).toEqual([]);
    expect(workspaceNavigation(true, true).map((item) => item.label)).toEqual([
      "Chat",
      "Data Model",
      "APIs",
      "Logs",
      "Deployments",
      "Settings",
    ]);
    expect(workspaceNavigation(true, false).map((item) => item.label)).toEqual([
      "Dashboards",
      "Data Model",
      "APIs",
      "Logs",
      "Deployments",
      "Settings",
    ]);
  });
});

describe("the Inbox in the rail", () => {
  it("sits above Settings, for those who maintain the model only", () => {
    expect(workspaceNavigation(true, true, true).map((item) => item.label)).not.toContain("Inbox");
    expect(workspaceNavigation(true, true, true, true).map((item) => item.label)).toEqual([
      "Chat",
      "Data Model",
      "APIs",
      "Logs",
      "Deployments",
      "Inbox",
      "Settings",
    ]);
  });

  it("shows the open count on the Inbox, and none when nothing is open", () => {
    const rail = (inboxCount: number) => (
      <TooltipProvider>
        <WorkspaceNavigation
          pathname="/chat"
          items={workspaceNavigation(true, true, true, true)}
          inboxCount={inboxCount}
        />
      </TooltipProvider>
    );
    render(rail(3));
    const link = screen.getByRole("link", { name: "Inbox, 3 open" });
    expect(link.getAttribute("href")).toBe("/inbox");
    expect(link.querySelector('[data-slot="inbox-count"]')?.textContent).toBe("3");
    cleanup();
    render(rail(0));
    expect(
      screen.getByRole("link", { name: "Inbox" }).querySelector('[data-slot="inbox-count"]'),
    ).toBeNull();
  });
});

// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { TooltipProvider } from "@/components/ui/tooltip";
import { WorkspaceAccountMenu } from "./workspace-account-menu";

vi.mock("@/lib/client/auth-client", () => ({ authClient: { signOut: vi.fn() } }));
vi.mock("./account-panel", () => ({ AccountPanel: () => null }));
vi.mock("./theme-menu", () => ({ ThemeMenu: () => null }));

globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;

afterEach(cleanup);

const menu = (props: Partial<Parameters<typeof WorkspaceAccountMenu>[0]> = {}) =>
  render(
    <TooltipProvider>
      <WorkspaceAccountMenu userEmail="admin@example.com" {...props} />
    </TooltipProvider>,
  );

describe("the account menu's update notice", () => {
  it("marks the button and links to the release notes", async () => {
    const notesUrl = "https://github.com/hypequery/hypequery/releases/tag/app-v1.3.0";
    menu({ update: { version: "1.3.0", notesUrl } });
    await userEvent.click(
      screen.getByRole("button", { name: "Open account menu (update available)" }),
    );
    const link = screen.getByRole("menuitem", { name: "Update to 1.3.0" });
    expect(link.getAttribute("href")).toBe(notesUrl);
    expect(link.getAttribute("rel")).toBe("noreferrer");
  });

  it("is absent when there is nothing newer", async () => {
    menu();
    await userEvent.click(screen.getByRole("button", { name: "Open account menu" }));
    expect(screen.queryByText(/Update to/)).toBeNull();
  });
});

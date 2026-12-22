// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { CUSTOMER_PAGES, SettingsNavigation, activeChild } from "./settings-navigation";

const mocks = vi.hoisted(() => ({ pathname: "/settings/customers" }));
vi.mock("next/navigation", () => ({
  usePathname: () => mocks.pathname,
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => ({ push: vi.fn(), prefetch: vi.fn() }),
}));

afterEach(cleanup);

describe("Settings › Customer access navigation", () => {
  it("hides workspace and organisation administration from Analysts", () => {
    mocks.pathname = "/settings/dashboards";
    render(
      <SettingsNavigation
        canViewWorkspace={false}
        canManageOrganization={false}
        canManageKeys={false}
      />,
    );
    expect(screen.getByRole("link", { name: "Dashboards" })).toBeTruthy();
    for (const name of ["Connection", "Projects", "Usage", "Organisation & members", "Keys"])
      expect(screen.queryByRole("link", { name })).toBeNull();
  });

  it("has no MCP access page: sign-in is in Access setup, connections on each customer's page", () => {
    expect(CUSTOMER_PAGES.map((page) => page.label)).toEqual([
      "Setup",
      "Customers",
      "Permission sets",
      "Limits",
      "Context",
    ]);
  });

  it("keeps Customers active on a customer's own page", () => {
    expect(activeChild("/settings/customers/7d0c2c1e", CUSTOMER_PAGES)).toBe("/settings/customers");
    expect(activeChild("/settings/customers", CUSTOMER_PAGES)).toBe("/settings/customers");
    expect(activeChild("/settings/customers/limits", CUSTOMER_PAGES)).toBe(
      "/settings/customers/limits",
    );
    expect(activeChild("/settings/keys", CUSTOMER_PAGES)).toBeNull();
  });

  it("expands Customer access in place, with Customers current on a customer's page", () => {
    mocks.pathname = "/settings/customers/7d0c2c1e-3b8a-4f6e-9a51-2c4d6e8f0a1b";
    render(
      <SettingsNavigation canViewWorkspace canManageOrganization canManageKeys canViewAccess />,
    );
    // No Back row: the section opens by itself around the page, beside every other section.
    expect(screen.queryByRole("button", { name: /^Back/ })).toBeNull();
    const section = screen.getByRole("button", { name: "Customer access" });
    expect(section.getAttribute("aria-expanded")).toBe("true");
    const current = screen.getByRole("link", { current: "page" });
    expect(current.textContent).toContain("Customers");
    expect(current.closest("ul")?.getAttribute("aria-label")).toBe("Customer access");
    expect(screen.getByRole("link", { name: "Keys" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Organisation & members" })).toBeTruthy();
    expect(screen.getByText("This project")).toBeTruthy();
    expect(screen.getByText("Organisation")).toBeTruthy();
    expect(screen.queryByRole("link", { name: /MCP access/ })).toBeNull();
  });

  it("opens and closes Customer access from its row, without navigating", async () => {
    const user = userEvent.setup();
    mocks.pathname = "/settings/keys";
    render(
      <SettingsNavigation canViewWorkspace canManageOrganization canManageKeys canViewAccess />,
    );
    expect(screen.getByRole("link", { name: "Keys" }).getAttribute("aria-current")).toBe("page");
    const section = screen.getByRole("button", { name: "Customer access" });
    // Off its pages it starts closed; its pages are hidden.
    expect(section.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByRole("link", { name: "Permission sets" })).toBeNull();
    await user.click(section);
    expect(section.getAttribute("aria-expanded")).toBe("true");
    const pages = within(screen.getByRole("list", { name: "Customer access" }));
    expect(pages.getAllByRole("link").map((link) => link.textContent)).toEqual([
      "Setup",
      "Customers",
      "Permission sets",
      "Limits",
      "Context",
    ]);
    expect(pages.getByRole("link", { name: "Limits" }).getAttribute("href")).toBe(
      "/settings/customers/limits",
    );
    // Keyboard too: it's a button controlling its list.
    section.focus();
    await user.keyboard("{Enter}");
    expect(section.getAttribute("aria-expanded")).toBe("false");
    const list = document.getElementById(section.getAttribute("aria-controls")!);
    expect(list?.getAttribute("aria-label")).toBe("Customer access");
    expect(list?.hidden).toBe(true);
  });
});

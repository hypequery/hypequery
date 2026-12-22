// @vitest-environment jsdom
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  ContentSidebar,
  SidebarNavigation,
  activeTrail,
  type SidebarNavigationItem,
} from "./content-sidebar";

afterEach(cleanup);

const tree = (active: string | null, onSelect = vi.fn()): SidebarNavigationItem[] => [
  { id: "overview", label: "Overview", active: active === "overview", onSelect },
  {
    id: "section:people",
    label: "People",
    children: ["members", "roles"].map((id) => ({
      id,
      label: id[0]!.toUpperCase() + id.slice(1),
      active: active === id,
      onSelect,
    })),
  },
  {
    id: "section:billing",
    label: "Billing",
    children: [{ id: "invoices", label: "Invoices", active: active === "invoices", onSelect }],
  },
  { id: "code", label: "Code", unavailable: "Only for code-deployed models." },
];
const section = (name: string) => screen.getByRole("button", { name });

describe("shared content sidebar", () => {
  it("gives links and dataset selectors identical active-row styling", () => {
    const link = renderToStaticMarkup(
      <SidebarNavigation
        label="Settings sections"
        items={[{ id: "general", label: "General", href: "/settings", active: true }]}
      />,
    );
    const action = renderToStaticMarkup(
      <SidebarNavigation
        label="Datasets"
        items={[{ id: "orders", label: "orders", onSelect: () => {}, active: true }]}
      />,
    );
    expect(link.match(/<a[^>]*class="([^"]+)"/)?.[1]).toBe(
      action.match(/<button[^>]*class="([^"]+)"/)?.[1],
    );
    expect(link).toContain('aria-current="page"');
    expect(action).toContain('aria-current="true"');
    expect(link).not.toMatch(/<h[1-6]/);
    expect(action).not.toMatch(/<h[1-6]/);
  });
  it("keeps loading placeholders in the same sidebar layout without a title", () => {
    const html = renderToStaticMarkup(
      <ContentSidebar
        label="Dataset sidebar"
        navigationLabel="Datasets"
        storageKey="test-sidebar-width"
        items={[]}
        loading
      />,
    );
    expect(html).toContain('aria-label="Datasets"');
    expect(html).not.toContain(">Datasets<");
    expect(html).not.toContain("Expand Dataset sidebar");
    expect(html).not.toContain("Collapse Dataset sidebar");
  });
  it("keeps optional context below the navigation rather than above it", () => {
    const html = renderToStaticMarkup(
      <SidebarNavigation
        label="Datasets"
        items={[{ id: "orders", label: "orders", onSelect: () => {} }]}
        footer="Draft revenue"
      />,
    );
    expect(html.indexOf("orders")).toBeLessThan(html.indexOf("Draft revenue"));
  });

  it("expands and collapses a section in place, several at once, without selecting anything", async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn();
    render(<SidebarNavigation label="Pages" items={tree("overview", onSelect)} />);
    expect(section("People").getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByRole("button", { name: "Members" })).toBeNull();
    await user.click(section("People"));
    await user.click(section("Billing"));
    expect(section("People").getAttribute("aria-expanded")).toBe("true");
    expect(section("Billing").getAttribute("aria-expanded")).toBe("true");
    // The chevron turns with it.
    expect(section("People").querySelector("svg")?.getAttribute("class")).toContain("rotate-90");
    // Its pages are a list, indented beneath it.
    const people = within(screen.getByRole("list", { name: "People" }));
    expect(people.getAllByRole("button").map((button) => button.textContent)).toEqual([
      "Members",
      "Roles",
    ]);
    expect(onSelect).not.toHaveBeenCalled();
    await user.click(people.getByRole("button", { name: "Roles" }));
    expect(onSelect).toHaveBeenCalledTimes(1);
    await user.click(section("People"));
    expect(section("People").getAttribute("aria-expanded")).toBe("false");
    expect(section("People").querySelector("svg")?.getAttribute("class")).not.toContain(
      "rotate-90",
    );
  });

  it("opens the active page's sections by itself, also when the page moves", () => {
    expect(activeTrail(tree("roles"))).toEqual(["section:people"]);
    expect(activeTrail(tree("overview"))).toEqual([]);
    const { rerender } = render(<SidebarNavigation label="Pages" items={tree("roles")} />);
    expect(section("People").getAttribute("aria-expanded")).toBe("true");
    expect(section("Billing").getAttribute("aria-expanded")).toBe("false");
    expect(screen.getByRole("button", { name: "Roles" }).getAttribute("aria-current")).toBe("true");
    rerender(<SidebarNavigation label="Pages" items={tree("invoices")} />);
    expect(section("Billing").getAttribute("aria-expanded")).toBe("true");
    // What was open stays open.
    expect(section("People").getAttribute("aria-expanded")).toBe("true");
  });

  it("locks an unavailable row: a lock at its far right, why on hover and focus, no action", async () => {
    const user = userEvent.setup();
    render(<SidebarNavigation label="Pages" items={tree("overview")} />);
    const code = screen.getByRole("button", { name: "Code" });
    expect(code.getAttribute("aria-disabled")).toBe("true");
    const [label, lock] = [...code.children];
    expect(label?.textContent).toBe("Code");
    expect(lock?.tagName.toLowerCase()).toBe("svg");
    expect(document.getElementById(code.getAttribute("aria-describedby")!)?.textContent).toBe(
      "Only for code-deployed models.",
    );
    await user.tab();
    await user.tab();
    await user.tab();
    await user.tab();
    expect(document.activeElement).toBe(code);
    expect((await screen.findByRole("tooltip")).textContent).toBe("Only for code-deployed models.");
  });
});

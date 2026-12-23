// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { StoredPermissionSet } from "@/lib/embed-admin/permission-set-form";

const nav = vi.hoisted(() => ({
  params: new URLSearchParams(),
  push: vi.fn(),
  back: vi.fn(),
  replace: vi.fn(),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: nav.push, back: nav.back, replace: nav.replace }),
  usePathname: () => "/settings/customers/permission-sets",
  useSearchParams: () => nav.params,
}));
import { PermissionSetsManager } from "./permission-sets-manager";

const stored: StoredPermissionSet = {
  id: "ps-1",
  name: "all-datasets",
  label: "All datasets",
  datasets: "*",
  starterPrompts: [],
  allowExport: false,
  showQuery: true,
  modelTier: "standard",
  limits: { messagesPerUserPerDay: 50, messagesPerTenantPerDay: 1000 },
  revision: 1,
};

beforeEach(() => {
  nav.params = new URLSearchParams();
  Object.values(nav).forEach((value) => typeof value === "function" && value.mockReset());
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(JSON.stringify({ permissionSets: [stored] }))),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("permission sets list", () => {
  it("opens a set's editor at its own URL, so Back returns to the list", async () => {
    const user = userEvent.setup();
    render(<PermissionSetsManager catalog={[]} canManage />);
    await user.click(await screen.findByRole("button", { name: "Options for All datasets" }));
    await user.click(
      within(await screen.findByRole("menu")).getByRole("menuitem", { name: "Edit" }),
    );
    expect(nav.push).toHaveBeenCalledWith("/settings/customers/permission-sets?set=ps-1");
  });

  it("shows the editor for the set in the URL, with a way back to the list", async () => {
    const user = userEvent.setup();
    nav.params = new URLSearchParams("set=ps-1");
    render(<PermissionSetsManager catalog={[]} canManage />);
    expect(await screen.findByRole("form", { name: "Edit All datasets" })).toBeTruthy();
    // Opened from a link, not from the list: going back would leave the page.
    await user.click(screen.getByRole("button", { name: "Permission sets" }));
    expect(nav.replace).toHaveBeenCalledWith("/settings/customers/permission-sets");
    expect(nav.back).not.toHaveBeenCalled();
  });

  it("opens the list for a set that no longer exists", async () => {
    nav.params = new URLSearchParams("set=gone");
    render(<PermissionSetsManager catalog={[]} canManage />);
    await vi.waitFor(() =>
      expect(nav.replace).toHaveBeenCalledWith("/settings/customers/permission-sets"),
    );
  });
});

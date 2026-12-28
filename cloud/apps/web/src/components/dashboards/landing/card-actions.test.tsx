// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { DashboardSummaryJson } from "@/lib/dashboards/client";

const client = vi.hoisted(() => ({
  readDashboard: vi.fn(),
  saveDashboard: vi.fn(),
  deleteDashboard: vi.fn(),
  setDashboardShared: vi.fn(),
  duplicateDashboard: vi.fn(),
  saveDashboardTheme: vi.fn(),
}));
const push = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));
vi.mock("@/lib/dashboards/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/dashboards/client")>()),
  ...client,
}));
import { DashboardsLanding } from "./dashboards-landing";

const luke = { id: "user-luke", name: "Luke Reilly" };
const sam = { id: "user-sam", name: "Sam Kim" };
/** Luke is signed in; Sam's dashboards are shared with him. */
const summary = (id: string, title: string, owner = luke) =>
  ({
    id,
    title,
    revision: 1,
    tileTypes: ["line"],
    mine: owner === luke,
    shared: owner !== luke,
    sharedAt: owner === luke ? null : "2026-10-21T10:00:00.000Z",
    tags: [],
    createdBy: owner,
    updatedBy: owner,
    createdAt: "2026-10-20T10:00:00.000Z",
    updatedAt: "2026-10-27T09:00:00.000Z",
  }) satisfies DashboardSummaryJson;
const dashboards = [summary("d1", "Revenue overview"), summary("d2", "Retention", sam)];
const DOCUMENT = { version: 1, title: "Revenue overview", tiles: [], filters: [] };

function landing(props: Partial<Parameters<typeof DashboardsLanding>[0]> = {}) {
  return render(<DashboardsLanding dashboards={dashboards} canEdit {...props} />);
}
const titles = () =>
  screen.getAllByRole("link").map((link) => link.querySelector("span")?.textContent);
async function openMenu(title: string) {
  await userEvent.click(screen.getByRole("button", { name: `Options for ${title}` }));
  return within(await screen.findByRole("menu"));
}

const showShared = () => fireEvent.mouseDown(screen.getByRole("tab", { name: /Shared with me/ }));

beforeEach(() => {
  Object.values(client).forEach((mock) => mock.mockReset());
  push.mockReset();
});
afterEach(cleanup);

describe("landing card actions", () => {
  it("renames a dashboard at its current revision, optimistically", async () => {
    client.readDashboard.mockResolvedValue({
      ok: true,
      value: { document: DOCUMENT, revision: 4 },
    });
    client.saveDashboard.mockResolvedValue({
      ok: true,
      value: { title: "Revenue", revision: 5, updatedBy: luke, updatedAt: "2026-10-28T09:00:00Z" },
    });
    landing();
    await userEvent.click(
      (await openMenu("Revenue overview")).getByRole("menuitem", { name: "Rename" }),
    );
    const name = screen.getByRole("textbox", { name: "Dashboard name" });
    await userEvent.clear(name);
    await userEvent.type(name, "Revenue{Enter}");
    expect(titles()).toContain("Revenue");
    await waitFor(() =>
      expect(client.saveDashboard).toHaveBeenCalledWith("d1", { ...DOCUMENT, title: "Revenue" }, 4),
    );
  });

  it("puts the name back and says why when a rename fails", async () => {
    client.readDashboard.mockResolvedValue({
      ok: true,
      value: { document: DOCUMENT, revision: 4 },
    });
    client.saveDashboard.mockResolvedValue({
      ok: false,
      status: 409,
      message: "Someone changed it.",
    });
    landing();
    await userEvent.click(
      (await openMenu("Revenue overview")).getByRole("menuitem", { name: "Rename" }),
    );
    await userEvent.type(screen.getByRole("textbox", { name: "Dashboard name" }), " 2{Enter}");
    expect((await screen.findByRole("alert")).textContent).toContain("Someone changed it.");
    expect(titles()).toContain("Revenue overview");
  });

  it("deletes after confirming, and restores the card on failure", async () => {
    client.deleteDashboard.mockResolvedValueOnce({ ok: false, status: 403, message: "Not yours." });
    landing();
    await userEvent.click(
      (await openMenu("Revenue overview")).getByRole("menuitem", { name: "Delete" }),
    );
    await userEvent.click(screen.getByRole("button", { name: "Delete" }));
    expect((await screen.findByRole("alert")).textContent).toContain("Not yours.");
    expect(titles()).toEqual(["Revenue overview"]);
    client.deleteDashboard.mockResolvedValueOnce({ ok: true, value: undefined });
    await userEvent.click(
      (await openMenu("Revenue overview")).getByRole("menuitem", { name: "Delete" }),
    );
    await userEvent.click(screen.getByRole("button", { name: "Delete" }));
    await waitFor(() =>
      expect(screen.queryByRole("link", { name: /Revenue overview/ })).toBeNull(),
    );
    expect(client.deleteDashboard).toHaveBeenLastCalledWith("d1");
  });

  it("shares the member's own dashboard and stops sharing it, optimistically", async () => {
    client.setDashboardShared.mockImplementation(async (_id: string, shared: boolean) => ({
      ok: true,
      value: { shared, sharedAt: shared ? "2026-10-28T09:00:00Z" : null },
    }));
    landing();
    await userEvent.click(
      (await openMenu("Revenue overview")).getByRole("menuitem", { name: "Share" }),
    );
    expect(client.setDashboardShared).toHaveBeenLastCalledWith("d1", true);
    expect(await screen.findByText("Shared")).toBeTruthy();
    await userEvent.click(
      (await openMenu("Revenue overview")).getByRole("menuitem", { name: "Stop sharing" }),
    );
    expect(client.setDashboardShared).toHaveBeenLastCalledWith("d1", false);
    await waitFor(() => expect(screen.queryByText("Shared")).toBeNull());
  });

  it("puts sharing back and says why when it fails", async () => {
    client.setDashboardShared.mockResolvedValue({ ok: false, status: 500, message: "Down." });
    landing();
    await userEvent.click(
      (await openMenu("Revenue overview")).getByRole("menuitem", { name: "Share" }),
    );
    expect((await screen.findByRole("alert")).textContent).toBe("Couldn’t share: Down.");
    expect(screen.queryByText("Shared")).toBeNull();
  });

  it("duplicates a dashboard someone else shared and opens the copy", async () => {
    client.duplicateDashboard.mockResolvedValue({ ok: true, value: { id: "copy-1" } });
    landing();
    showShared();
    const menu = await openMenu("Retention");
    expect(menu.queryByRole("menuitem", { name: "Rename" })).toBeNull();
    expect(menu.queryByRole("menuitem", { name: /Share/ })).toBeNull();
    await userEvent.click(menu.getByRole("menuitem", { name: "Duplicate" }));
    expect(client.duplicateDashboard).toHaveBeenCalledWith("d2");
    await waitFor(() => expect(push).toHaveBeenCalledWith("/dashboards/copy-1"));
  });

  it("offers Delete on someone else's shared dashboard only to an Admin", async () => {
    landing();
    showShared();
    expect((await openMenu("Retention")).queryByRole("menuitem", { name: "Delete" })).toBeNull();
    cleanup();
    landing({ canDeleteAll: true });
    showShared();
    expect((await openMenu("Retention")).getByRole("menuitem", { name: "Delete" })).toBeTruthy();
  });

  it("shows no menu or theme to roles that cannot edit", () => {
    landing({ canEdit: false });
    expect(screen.queryByRole("button", { name: /Options for/ })).toBeNull();
    expect(screen.queryByRole("button", { name: "Theme" })).toBeNull();
  });
});

describe("landing theme", () => {
  const saved = { palette: "sunset", custom: null, revision: 2, updatedBy: luke, updatedAt: null };

  it("colours the card previews with the project's theme", () => {
    const { container } = landing({ theme: { ...saved, palette: "forest" } });
    expect(container.querySelector("style")?.textContent).toContain("--chart-1:#2e7d32;");
  });

  it("saves a preset for every dashboard and recolours the previews", async () => {
    client.saveDashboardTheme.mockResolvedValue({ ok: true, value: saved });
    const { container } = landing();
    await userEvent.click(screen.getByRole("button", { name: "Theme" }));
    expect(screen.getByText("Applies to every dashboard in this project.")).toBeTruthy();
    await userEvent.click(screen.getByRole("radio", { name: "Sunset" }));
    expect(screen.getByRole("radio", { name: "Sunset" }).getAttribute("aria-checked")).toBe("true");
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(client.saveDashboardTheme).toHaveBeenCalledWith({ palette: "sunset", custom: null }, 0);
    await waitFor(() =>
      expect(container.querySelector("style")?.textContent).toContain("--chart-1:#c9384f;"),
    );
  });

  it("edits custom colours from the current palette", async () => {
    client.saveDashboardTheme.mockResolvedValue({ ok: false, status: 409, message: "Stale." });
    landing();
    await userEvent.click(screen.getByRole("button", { name: "Theme" }));
    await userEvent.click(screen.getByRole("radio", { name: "Custom" }));
    const first = screen.getByLabelText("Light colour 1") as HTMLInputElement;
    expect(first.value).toBe("#2a78d6");
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(client.saveDashboardTheme.mock.calls[0]![0].palette).toBe("custom");
    expect((await screen.findByRole("alert")).textContent).toBe("Stale.");
  });
});

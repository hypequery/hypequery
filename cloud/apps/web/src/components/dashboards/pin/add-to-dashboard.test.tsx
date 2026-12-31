// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { AnswerMenu } from "@hypequery/embed/internal/ui";
import type { AnalysisDocument } from "@/lib/analyses/document";
import type { DashboardJson, DashboardSummaryJson } from "@/lib/dashboards/client";
import { AddToDashboard } from "./add-to-dashboard";

const api = vi.hoisted(() => ({
  listDashboards: vi.fn(),
  readDashboard: vi.fn(),
  saveDashboard: vi.fn(),
  createDashboard: vi.fn(),
}));
vi.mock("@/lib/dashboards/client", async (actual) => ({
  ...(await actual<typeof import("@/lib/dashboards/client")>()),
  ...api,
}));

const answer = {
  answerId: "toolu_1",
  title: "Revenue by month",
  dataset: "orders",
  query: { measures: ["revenue"], by: "month" as const },
  chart: { type: "bar" as const, x: "month", y: ["revenue"] },
};
const tile = {
  title: answer.title,
  dataset: answer.dataset,
  query: answer.query,
  chart: answer.chart,
};

const summary = (id: string, title: string, mine = true): DashboardSummaryJson => ({
  id,
  title,
  revision: 1,
  tileTypes: [],
  mine,
  shared: !mine,
  sharedAt: mine ? null : "2026-10-27T00:00:00Z",
  tags: [],
  createdBy: null,
  updatedBy: null,
  createdAt: "2026-10-27T00:00:00Z",
  updatedAt: "2026-10-27T00:00:00Z",
});
const dashboard = (
  id: string,
  title: string,
  revision: number,
  tiles: AnalysisDocument["tiles"] = [],
): DashboardJson => ({
  ...summary(id, title),
  revision,
  document: { version: 1, title, tiles, filters: [] },
});
const ok = <T,>(value: T) => ({ ok: true as const, value });

beforeEach(() => {
  api.listDashboards.mockResolvedValue(
    ok([summary("d1", "Sales overview"), summary("d2", "Growth")]),
  );
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

/** As on an answer card: an item in its "More actions" menu. */
async function openMenu(onOpen?: (dashboardId: string, revision: number) => void) {
  const user = userEvent.setup();
  render(
    <AnswerMenu>
      <AddToDashboard answer={answer} {...(onOpen ? { onOpen } : {})} />
    </AnswerMenu>,
  );
  await user.click(screen.getByRole("button", { name: "More actions" }));
  await user.click(await screen.findByRole("menuitem", { name: "Add to dashboard" }));
  return user;
}

describe("add to dashboard", () => {
  it("is an item in the card's menu, and gives focus back to its button on Escape", async () => {
    const user = await openMenu();
    expect(screen.queryByRole("menu", { name: "More actions" })).toBeNull();
    expect(await screen.findByRole("button", { name: "Growth" })).toBeTruthy();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("button", { name: "Growth" })).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "More actions" }));
  });

  it("isn't offered outside an answer card's menu", () => {
    render(<AddToDashboard answer={answer} />);
    expect(screen.queryByText("Add to dashboard")).toBeNull();
  });

  it("adds the answer as a tile with the same query and chart, saving on the revision read", async () => {
    api.readDashboard.mockResolvedValue(ok(dashboard("d1", "Sales overview", 4)));
    api.saveDashboard.mockResolvedValue(ok(dashboard("d1", "Sales overview", 5)));
    const user = await openMenu();
    expect(await screen.findByRole("button", { name: "Growth" })).toBeTruthy();
    expect(screen.queryByRole("searchbox")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Sales overview" }));
    expect(api.saveDashboard).toHaveBeenCalledWith(
      "d1",
      expect.objectContaining({ tiles: [{ id: "tile-1", ...tile }] }),
      4,
    );
    expect((await screen.findByRole("status")).textContent).toContain("Added to Sales overview");
    expect(screen.getByRole("link", { name: "Open dashboard" }).getAttribute("href")).toBe(
      "/dashboards/d1",
    );
  });

  it("offers only the member's own dashboards, not ones shared with them", async () => {
    api.listDashboards.mockResolvedValue(
      ok([summary("d1", "Sales overview"), summary("d3", "Sam's board", false)]),
    );
    await openMenu();
    expect(await screen.findByRole("button", { name: "Sales overview" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Sam's board" })).toBeNull();
  });

  it("creates a new dashboard titled after the answer", async () => {
    api.createDashboard.mockResolvedValue(ok(dashboard("d9", answer.title, 1)));
    const user = await openMenu();
    await user.click(await screen.findByRole("button", { name: /New dashboard/ }));
    expect(api.createDashboard).toHaveBeenCalledWith({
      version: 1,
      title: "Revenue by month",
      tiles: [{ id: "tile-1", ...tile }],
      filters: [],
    });
    expect((await screen.findByRole("link", { name: "Open dashboard" })).getAttribute("href")).toBe(
      "/dashboards/d9",
    );
  });

  it("opens a new dashboard beside Production's chat instead of leaving it", async () => {
    api.createDashboard.mockResolvedValue(ok(dashboard("d9", answer.title, 1)));
    const onOpen = vi.fn();
    const user = await openMenu(onOpen);
    await user.click(await screen.findByRole("button", { name: /New dashboard/ }));
    await screen.findByRole("status");
    expect(onOpen).toHaveBeenCalledWith("d9", 1);
    expect(screen.queryByRole("link", { name: "Open dashboard" })).toBeNull();
    // Closed meanwhile, the button opens it beside the chat again.
    await user.click(screen.getByRole("button", { name: "Open dashboard" }));
    expect(onOpen).toHaveBeenLastCalledWith("d9", 1);
  });

  it("opens an existing dashboard beside the chat at the revision it saved", async () => {
    api.readDashboard.mockResolvedValue(ok(dashboard("d1", "Sales overview", 4)));
    api.saveDashboard.mockResolvedValue(ok(dashboard("d1", "Sales overview", 5)));
    const onOpen = vi.fn();
    const user = await openMenu(onOpen);
    await user.click(await screen.findByRole("button", { name: "Sales overview" }));
    await screen.findByRole("status");
    expect(onOpen).toHaveBeenCalledWith("d1", 5);
  });

  it("retries once on top of the current dashboard when the save was stale", async () => {
    const theirs = dashboard("d1", "Sales overview", 6, [
      { id: "tile-1", ...tile, title: "Theirs" },
    ]);
    api.readDashboard.mockResolvedValue(ok(dashboard("d1", "Sales overview", 5)));
    api.saveDashboard
      .mockResolvedValueOnce({ ok: false, status: 409, message: "Stale.", current: theirs })
      .mockResolvedValueOnce(ok(dashboard("d1", "Sales overview", 7)));
    const user = await openMenu();
    await user.click(await screen.findByRole("button", { name: "Sales overview" }));
    expect(await screen.findByRole("link", { name: "Open dashboard" })).toBeTruthy();
    expect(api.saveDashboard).toHaveBeenCalledTimes(2);
    expect(api.saveDashboard).toHaveBeenLastCalledWith(
      "d1",
      expect.objectContaining({ tiles: [theirs.document.tiles[0], { id: "tile-2", ...tile }] }),
      6,
    );
  });

  it("shows the API's refusal inline", async () => {
    api.readDashboard.mockResolvedValue(ok(dashboard("d2", "Growth", 1)));
    api.saveDashboard.mockResolvedValue({
      ok: false,
      status: 400,
      message: "orders is scoped by tenant, so it can't be shown on a hypequery dashboard.",
    });
    const user = await openMenu();
    await user.click(await screen.findByRole("button", { name: "Growth" }));
    expect((await screen.findByRole("alert")).textContent).toContain("scoped by tenant");
    expect(screen.queryByRole("link", { name: "Open dashboard" })).toBeNull();
  });

  it("offers a search when there are many dashboards", async () => {
    api.listDashboards.mockResolvedValue(
      ok(Array.from({ length: 10 }, (_, index) => summary(`d${index}`, `Board ${index}`))),
    );
    const user = await openMenu();
    await user.type(await screen.findByRole("searchbox", { name: "Search dashboards" }), "7");
    expect(screen.getByRole("button", { name: "Board 7" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Board 3" })).toBeNull();
  });
});

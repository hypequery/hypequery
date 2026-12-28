// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { DashboardChange } from "@/lib/dashboards/assistant";
import { DashboardChangeCard } from "./dashboard-change-card";

const api = vi.hoisted(() => ({ restoreDashboardVersion: vi.fn() }));
vi.mock("@/lib/dashboards/client", () => api);

const ID = "7d0c2c1e-3b8a-4f6e-9a51-2c4d6e8f0a1b";
const change = (overrides: Partial<DashboardChange> = {}): DashboardChange => ({
  action: "updated",
  dashboardId: ID,
  title: "Revenue overview",
  fromRevision: 4,
  revision: 5,
  summary: [{ kind: "+", text: "Tile: Refund rate" }],
  ...overrides,
});

beforeEach(() => {
  api.restoreDashboardVersion.mockResolvedValue({ ok: true, value: {} });
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

it("lists the turn's changes to one dashboard and undoes them to the revision before it", async () => {
  const onUndone = vi.fn();
  render(
    <DashboardChangeCard
      changes={[
        change(),
        change({ fromRevision: 5, revision: 6, summary: [{ kind: "~", text: "Filters: region" }] }),
      ]}
      latest
      openedId={ID}
      onUndone={onUndone}
    />,
  );
  expect(screen.getByText("Tile: Refund rate")).toBeTruthy();
  expect(screen.getByText("Filters: region")).toBeTruthy();
  // Beside its own dashboard, the card needs no link to it.
  expect(screen.queryByRole("link", { name: "Open dashboard" })).toBeNull();
  await userEvent.click(screen.getByRole("button", { name: "Undo" }));
  expect(api.restoreDashboardVersion).toHaveBeenCalledWith(ID, 4, 6);
  expect(await screen.findByText("Undone.")).toBeTruthy();
  // The dashboard whose changes were undone reloads.
  expect(onUndone).toHaveBeenCalledWith(ID);
});

it("won't undo over a save made since, and points to the history", async () => {
  // The restore is refused when the dashboard is no longer at the turn's last revision.
  api.restoreDashboardVersion.mockResolvedValue({ ok: false, status: 409, message: "Stale." });
  const onUndone = vi.fn();
  render(<DashboardChangeCard changes={[change()]} latest onUndone={onUndone} />);
  await userEvent.click(screen.getByRole("button", { name: "Undo" }));
  expect((await screen.findByRole("alert")).textContent).toMatch(/changed since/);
  expect(api.restoreDashboardVersion).toHaveBeenCalledWith(ID, 4, 5);
  expect(onUndone).not.toHaveBeenCalled();
});

it("shows why any other failed undo failed", async () => {
  api.restoreDashboardVersion.mockResolvedValue({
    ok: false,
    status: 0,
    message: "Couldn't reach hypequery.",
  });
  render(<DashboardChangeCard changes={[change()]} latest />);
  await userEvent.click(screen.getByRole("button", { name: "Undo" }));
  expect((await screen.findByRole("alert")).textContent).toMatch(/Couldn't reach hypequery/);
});

it("links to a dashboard the Production chat created, with no Undo", () => {
  render(
    <DashboardChangeCard
      changes={[change({ action: "created", fromRevision: undefined, revision: 1 })]}
      latest
    />,
  );
  expect(screen.getByRole("link", { name: "Open dashboard" }).getAttribute("href")).toBe(
    `/dashboards/${ID}`,
  );
  expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
});

it("offers Undo only on the latest turn", () => {
  render(<DashboardChangeCard changes={[change()]} latest={false} />);
  expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
});

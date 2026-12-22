// @vitest-environment jsdom
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { EmbedClient } from "./client";
import { EmbedProvider } from "./context";
import { DashboardLibrary } from "./library";
import type { DashboardSummary, HostEvent } from "./protocol";

afterEach(cleanup);

const summary = (overrides: Partial<DashboardSummary>): DashboardSummary => ({
  id: "d1",
  title: "Carriers",
  tileCount: 2,
  tileTypes: ["kpi", "line"],
  updatedAt: "2026-10-21T00:00:00Z",
  revision: 3,
  shared: false,
  ...overrides,
});

function fakeClient() {
  const mocks = {
    getUsage: vi.fn(async () => ({ used: 0, remaining: 50, resetsAt: "" })),
    getCatalog: vi.fn(async () => ({ datasets: [], permissions: {} })),
    listDashboards: vi.fn(async (scope: "mine" | "shared" = "mine") =>
      scope === "mine"
        ? [summary({}), summary({ id: "d2", title: "Regions", tileTypes: [], tileCount: 0 })]
        : [
            summary({ id: "d1", mine: true, shared: true }),
            summary({ id: "d3", title: "Team overview", mine: false, shared: true }),
          ],
    ),
    createDashboard: vi.fn(async () => ({ id: "new-1", title: "Untitled dashboard", revision: 1 })),
    getDashboard: vi.fn(async (id: string) => ({
      id,
      title: "Carriers",
      revision: 3,
      updatedAt: "2026-10-21T00:00:00Z",
      document: { version: 1, title: "Carriers", tiles: [], filters: [] },
    })),
    saveDashboard: vi.fn(async (id: string, document: { title: string }) => ({
      id,
      title: document.title,
      revision: 4,
      updatedAt: "2026-10-22T00:00:00Z",
    })),
    shareDashboard: vi.fn(async (_id: string, shared: boolean) => shared),
    deleteDashboard: vi.fn(async () => undefined),
    duplicateDashboard: vi.fn(async () => ({ id: "copy-1", title: "Copy", revision: 1 })),
  };
  Object.assign(mocks, { identityVersion: 0, onIdentityChange: () => () => {} });
  return mocks as typeof mocks & EmbedClient;
}

function library(client = fakeClient(), onOpen = vi.fn(), events: HostEvent[] = []) {
  render(
    <EmbedProvider client={client} onEvent={(event) => events.push(event)}>
      <DashboardLibrary onOpen={onOpen} />
    </EmbedProvider>,
  );
  return { client, onOpen, events };
}

async function openMenu(title: string) {
  await userEvent.click(await screen.findByRole("button", { name: `Options for ${title}` }));
  return within(await screen.findByRole("menu"));
}

describe("the embed's dashboards list, as the app's Dashboards page", () => {
  it("shows the person's own as cards, and others' shared ones under Shared with me", async () => {
    library();
    expect(await screen.findByRole("tab", { name: /Mine\s*2/ })).toBeTruthy();
    // Their own shared one is under Mine only; someone else's is under Shared with me.
    expect(screen.getByRole("tab", { name: /Shared with me\s*1/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: /Carriers.*2 tiles/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: /Regions.*No tiles/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: "New dashboard" })).toBeTruthy();
  });

  it("starts a blank dashboard and opens it", async () => {
    const { client, onOpen, events } = library();
    await userEvent.click(await screen.findByRole("button", { name: "New dashboard" }));
    await waitFor(() => expect(onOpen).toHaveBeenCalledWith("new-1"));
    expect(client.createDashboard).toHaveBeenCalledWith(
      expect.objectContaining({ title: "Untitled dashboard", tiles: [] }),
    );
    expect(events).toEqual([{ type: "dashboardSaved", dashboardId: "new-1", revision: 1 }]);
  });

  it("renames, shares and deletes the person's own from its menu", async () => {
    const { client } = library();
    await (
      await openMenu("Carriers")
    )
      .findByRole("menuitem", { name: "Rename" })
      .then(userEvent.click);
    const name = await screen.findByRole("textbox", { name: "Dashboard name" });
    await userEvent.clear(name);
    await userEvent.type(name, "Carrier review{Enter}");
    expect(await screen.findByRole("button", { name: /^Carrier review/ })).toBeTruthy();
    expect(client.saveDashboard).toHaveBeenCalledWith(
      "d1",
      expect.objectContaining({ title: "Carrier review" }),
      3,
    );

    await userEvent.click(
      (await openMenu("Carrier review")).getByRole("menuitem", { name: "Share" }),
    );
    await waitFor(() => expect(client.shareDashboard).toHaveBeenCalledWith("d1", true));
    expect(await screen.findByRole("button", { name: /^Carrier review.*Shared/ })).toBeTruthy();

    await userEvent.click((await openMenu("Regions")).getByRole("menuitem", { name: "Delete" }));
    await userEvent.click(await screen.findByRole("button", { name: "Delete" }));
    await waitFor(() => expect(client.deleteDashboard).toHaveBeenCalledWith("d2"));
    expect(screen.queryByRole("button", { name: /^Regions/ })).toBeNull();
  });

  it("offers only Duplicate on someone else's, and opens the copy", async () => {
    const { client, onOpen } = library();
    await userEvent.click(await screen.findByRole("tab", { name: /Shared with me/ }));
    const menu = await openMenu("Team overview");
    expect(menu.queryByRole("menuitem", { name: "Rename" })).toBeNull();
    expect(menu.queryByRole("menuitem", { name: "Delete" })).toBeNull();
    await userEvent.click(menu.getByRole("menuitem", { name: "Duplicate" }));
    await waitFor(() => expect(onOpen).toHaveBeenCalledWith("copy-1"));
    expect(client.duplicateDashboard).toHaveBeenCalledWith("d3");
  });

  it("puts a card back and says why when a change fails", async () => {
    const client = fakeClient();
    client.deleteDashboard.mockRejectedValue(new Error("Not allowed."));
    library(client);
    await userEvent.click((await openMenu("Regions")).getByRole("menuitem", { name: "Delete" }));
    await userEvent.click(await screen.findByRole("button", { name: "Delete" }));
    expect(await screen.findByText("Couldn’t delete: Not allowed.")).toBeTruthy();
    expect(screen.getByRole("button", { name: /^Regions/ })).toBeTruthy();
  });
});

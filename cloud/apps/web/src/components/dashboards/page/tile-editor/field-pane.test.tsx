// @vitest-environment jsdom
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { DashboardSourceProvider, TileEditor } from "@hypequery/embed/internal/dashboard";
import type { DashboardJson } from "@/lib/dashboards/client";
import type { DashboardDatasetFields } from "@/lib/dashboards/field-catalog";
import { cloudDashboardSource } from "../cloud-source";
import { TileEditorPage } from "../tile-editor-page";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
  usePathname: () => window.location.pathname,
  useSearchParams: () => new URLSearchParams(window.location.search),
}));

/** jsdom lays nothing out: the editor's width, in pixels. */
let width = 1200;
afterEach(() => {
  cleanup();
  width = 1200;
  vi.unstubAllGlobals();
});
beforeAll(() => {
  HTMLElement.prototype.scrollIntoView = () => {};
  Object.defineProperty(HTMLElement.prototype, "offsetWidth", { get: () => width });
});

const fields: DashboardDatasetFields[] = [
  {
    dataset: "orders",
    label: "orders",
    measures: [
      { name: "revenue", label: "Revenue" },
      { name: "orders", label: "Orders" },
    ],
    dimensions: [
      { name: "region", label: "Region", type: "string", joined: false },
      { name: "createdAt", label: "Created", type: "timestamp", joined: false },
    ],
    filters: [],
    timeField: true,
  },
];

function open(datasets = fields) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json({ rows: [{ revenue: 1200 }] })),
  );
  render(
    <TileEditorPage
      dashboard={
        {
          id: "7d0f5a52-8a43-4a43-9a3e-2b1f0a3c9d11",
          title: "Overview",
          document: { version: 1, title: "Overview", tiles: [], filters: [] },
          revision: 1,
          mine: true,
          shared: false,
          sharedAt: null,
          brokenTiles: [],
        } as unknown as DashboardJson
      }
      catalog={[
        {
          dataset: "orders",
          dateFilter: null,
          countMeasure: null,
          filters: [
            { name: "region", field: "region", label: "Region", type: "string", operators: ["eq"] },
          ],
        },
      ]}
      fields={datasets}
      tileId={null}
      view=""
      back="/dashboards"
    />,
  );
}

const pane = () => within(screen.getByRole("complementary", { name: "Fields" }));
const picked = () =>
  pane()
    .getAllByRole("button", { pressed: true })
    .map((button) => button.getAttribute("aria-label"));

const current = () => screen.getByRole("tab", { selected: true }).textContent;

/** Picks "Region is EMEA" in the filter just opened: its fields are listed at once. */
async function pickRegion(actor: ReturnType<typeof userEvent.setup>) {
  await actor.click(await screen.findByRole("option", { name: "Region" }));
  await actor.keyboard("EMEA{Enter}");
}

describe("the tile editor's field pane", { timeout: 20_000 }, () => {
  it("picks the dataset, measures and groups in place of the rows", async () => {
    const actor = userEvent.setup({ delay: null });
    open();
    expect(screen.queryByRole("button", { name: "Add measure" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Add group" })).toBeNull();
    expect(pane().queryByRole("combobox", { name: "Dataset" })).toBeNull();

    await actor.click(pane().getByRole("button", { name: "Revenue" }));
    await actor.click(pane().getByRole("button", { name: "Region" }));
    expect(picked()).toEqual(["Revenue", "Region"]);
    // Nothing repeats them beside the pane.
    expect(screen.queryByRole("button", { name: "Remove Revenue" })).toBeNull();
    await actor.click(pane().getByRole("button", { name: "Region" }));
    expect(picked()).toEqual(["Revenue"]);
  });

  it("offers the dataset where there is a choice, and starts its fields afresh", async () => {
    open([...fields, { ...fields[0]!, dataset: "users", label: "users" }]);
    expect(pane().getByRole("combobox", { name: "Dataset" }).textContent).toBe("orders");
    expect(screen.getAllByRole("combobox", { name: "Dataset" })).toHaveLength(1);
  });

  it("keeps ratios and a measure's options in the list, on any tab", async () => {
    const actor = userEvent.setup({ delay: null });
    open();
    expect(pane().queryByRole("button", { name: "Options for Revenue" })).toBeNull();
    await actor.click(pane().getByRole("button", { name: "Revenue" }));
    await actor.click(pane().getByRole("button", { name: "Options for Revenue" }));
    expect(screen.getByRole("dialog", { name: "Options for Revenue" })).toBeTruthy();
    await actor.keyboard("{Escape}");
    await actor.click(pane().getByRole("button", { name: "Ratio of two measures" }));
    expect(await screen.findByRole("dialog", { name: /^Change / })).toBeTruthy();
    await actor.keyboard("{Escape}");
    // A row of the list: no "Show" row comes back, and the tab stays.
    expect(pane().getByRole("button", { name: "Change Revenue / Orders" })).toBeTruthy();
    expect(current()).toBe("Filters");
    await actor.click(screen.getByRole("tab", { name: "Data" }));
    expect(screen.queryByRole("group", { name: "Measures" })).toBeNull();
    await actor.click(pane().getByRole("button", { name: "Remove Revenue / Orders" }));
    expect(pane().queryByRole("button", { name: "Change Revenue / Orders" })).toBeNull();
    expect(picked()).toEqual(["Revenue"]);
  });

  it("shows a ratio made while a search was narrowing the list", async () => {
    const actor = userEvent.setup({ delay: null });
    open();
    const search = pane().getByRole("searchbox", { name: "Search all fields" });
    await actor.type(search, "rev");
    await actor.click(pane().getByRole("button", { name: "Ratio of two measures" }));
    await actor.keyboard("{Escape}");
    expect((search as HTMLInputElement).value).toBe("");
    expect(pane().getByRole("button", { name: /^Change .+ \/ / })).toBeTruthy();
  });

  it("leads with Filters, with a name for a tile that has nothing picked", () => {
    open();
    const tabs = screen.getAllByRole("tab").map((tab) => tab.textContent);
    expect(tabs.slice(0, 3)).toEqual(["Filters", "Data", "Display"]);
    expect(current()).toBe("Filters");
    expect(screen.getByRole("heading", { name: "Untitled tile" })).toBeTruthy();
  });

  it("filters a measure from its row, which stays picked", async () => {
    const actor = userEvent.setup({ delay: null });
    open();
    await actor.click(pane().getByRole("button", { name: "Revenue" }));
    const filter = () => screen.getByRole("dialog", { name: /^Filter Revenue/ });
    await actor.click(pane().getByRole("button", { name: "Filter Revenue" }));
    expect(filter()).toBeTruthy();
    expect(picked()).toEqual(["Revenue"]);
    // Closed with no condition (its list of fields, then itself), nothing changed.
    await actor.keyboard("{Escape}{Escape}");
    expect(picked()).toEqual(["Revenue"]);
    expect(current()).toBe("Filters");

    await actor.click(pane().getByRole("button", { name: "Filter Revenue" }));
    await pickRegion(actor);
    // The first condition makes it another column of the query; its filter stays open.
    expect(filter()).toBeTruthy();
    expect(picked()).toHaveLength(1);
    expect(picked()[0]).toMatch(/^Revenue \(Region.*EMEA/);

    // Beside the whole, e.g. to compare the two.
    await actor.click(within(filter()).getByRole("button", { name: "Also show it unfiltered" }));
    expect(picked()).toHaveLength(2);
    expect(picked()[0]).toBe("Revenue");
  });

  it("gives way to the rows in a narrow editor", () => {
    width = 900;
    open();
    expect(screen.queryByRole("complementary", { name: "Fields" })).toBeNull();
    expect(screen.getByRole("button", { name: "Add measure" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Add group" })).toBeTruthy();
    // They are on Data, so it leads.
    expect(screen.getByRole("tab", { selected: true }).textContent).toBe("Data");
  });

  it("is in the editor dialog only where the host asks for it", () => {
    const dialog = (fieldPane: boolean) => (
      <DashboardSourceProvider source={cloudDashboardSource(true)}>
        <TileEditor
          open
          onOpenChange={() => {}}
          fields={fields}
          onSave={vi.fn()}
          fieldPane={fieldPane}
        />
      </DashboardSourceProvider>
    );
    const { rerender } = render(dialog(false));
    expect(screen.queryByRole("complementary", { name: "Fields" })).toBeNull();
    rerender(dialog(true));
    expect(pane().getByRole("button", { name: "Revenue" })).toBeTruthy();
  });

  it("asks for a dataset while none is picked", () => {
    render(
      <DashboardSourceProvider source={cloudDashboardSource(true)}>
        <TileEditor open onOpenChange={() => {}} fields={[]} onSave={vi.fn()} fieldPane />
      </DashboardSourceProvider>,
    );
    expect(pane().getByText("Pick a dataset to see its fields.")).toBeTruthy();
  });

  it("narrows the list by search and drops timestamps under a time grain", async () => {
    const actor = userEvent.setup({ delay: null });
    open();
    const search = pane().getByRole("searchbox", { name: "Search all fields" });

    await actor.type(search, "rev");
    expect(pane().queryByRole("button", { name: "Orders" })).toBeNull();
    // Nothing to group by matches, so its heading goes too.
    expect(pane().queryByRole("heading", { name: "Group by" })).toBeNull();
    await actor.clear(search);
    await actor.type(search, "nothing like this");
    expect(pane().getByText("No fields match.")).toBeTruthy();
    await actor.clear(search);

    await actor.click(screen.getByRole("tab", { name: "Data" }));
    await actor.click(
      within(screen.getByRole("group", { name: "Time grain" })).getByRole("button", {
        name: "Month",
      }),
    );
    expect(pane().queryByRole("button", { name: "Created" })).toBeNull();
    expect(pane().getByRole("button", { name: "Region" })).toBeTruthy();
  });

  it("groups by day when its date is picked, not by the moment", async () => {
    const actor = userEvent.setup({ delay: null });
    open([{ ...fields[0]!, timeKeys: [{ name: "createdAt", label: "Created" }] }]);
    await actor.click(pane().getByRole("button", { name: "Created" }));
    expect(picked()).toEqual(["Created"]);
    expect(pane().getByText("By day")).toBeTruthy();
    await actor.click(pane().getByRole("button", { name: "Created" }));
    expect(pane().queryByText("By day")).toBeNull();
  });

  it("saves from beside the breadcrumb, without the tile's title when it is removed", async () => {
    const actor = userEvent.setup({ delay: null });
    open();
    const header = document.querySelector<HTMLElement>('[data-slot="pane-header"]')!;
    const save = within(header).getByRole("button", { name: "Add tile" });
    expect(within(header).getByRole("button", { name: "Cancel" })).toBeTruthy();
    await actor.click(pane().getByRole("button", { name: "Revenue" }));
    const preview = within(screen.getByRole("region", { name: "Preview" }));
    expect(preview.getByRole("heading", { name: "Revenue" })).toBeTruthy();
    await actor.click(screen.getByRole("button", { name: "Remove title from the tile" }));
    expect(preview.queryByRole("heading", { name: "Revenue" })).toBeNull();

    await actor.click(save);
    const saved = vi
      .mocked(fetch)
      .mock.calls.map(([, init]) => String(init?.body ?? ""))
      .find((body) => body.includes('"tiles"'));
    // It keeps its name for menus, downloads and screen readers.
    expect(JSON.parse(saved!)).toMatchObject({
      document: { tiles: [{ title: "Revenue", hideTitle: true }] },
    });
  });
});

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

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
beforeAll(() => {
  HTMLElement.prototype.scrollIntoView = () => {};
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

function open() {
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
      catalog={[{ dataset: "orders", dateFilter: null, countMeasure: null, filters: [] }]}
      fields={fields}
      tileId={null}
      tab="data"
      view=""
      back="/dashboards"
    />,
  );
}

const pane = () => within(screen.getByRole("complementary", { name: "Fields" }));
const chips = (row: string) =>
  within(screen.getByRole("group", { name: row }))
    .queryAllByRole("button", { name: /^Remove / })
    .map((button) => button.getAttribute("aria-label")!.replace(/^Remove /, ""));

describe("the tile editor's field pane", { timeout: 20_000 }, () => {
  it("adds and removes measures and groups, in step with the chips", async () => {
    const actor = userEvent.setup({ delay: null });
    open();
    const revenue = () => pane().getByRole("button", { name: "Revenue" });

    await actor.click(revenue());
    await actor.click(pane().getByRole("button", { name: "Region" }));
    expect(chips("Measures")).toEqual(["Revenue"]);
    expect(chips("Group by")).toEqual(["Region"]);
    expect(revenue().getAttribute("aria-pressed")).toBe("true");

    await actor.click(screen.getByRole("button", { name: "Remove Revenue" }));
    expect(revenue().getAttribute("aria-pressed")).toBe("false");
    await actor.click(pane().getByRole("button", { name: "Region" }));
    expect(chips("Group by")).toEqual([]);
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

    await actor.click(
      within(screen.getByRole("group", { name: "Time grain" })).getByRole("button", {
        name: "Month",
      }),
    );
    expect(pane().queryByRole("button", { name: "Created" })).toBeNull();
    expect(pane().getByRole("button", { name: "Region" })).toBeTruthy();
  });
});

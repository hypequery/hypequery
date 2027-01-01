// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render as renderUi, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { AnalysisTile } from "@/lib/analyses/document";
import type { DashboardDatasetFields } from "@/lib/dashboards/field-catalog";
import { DashboardTile, DashboardSourceProvider } from "@hypequery/embed/internal/dashboard";
import type { ReactNode } from "react";
import { cloudDashboardSource } from "./cloud-source";

// The editor previews and lists values through the page's dashboard source.
const cloud = cloudDashboardSource(true);
const render = (ui: ReactNode) =>
  renderUi(ui, {
    wrapper: ({ children }) => (
      <DashboardSourceProvider source={cloud}>{children}</DashboardSourceProvider>
    ),
  });

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const tile: AnalysisTile = {
  id: "t1",
  title: "Revenue",
  dataset: "orders",
  query: { measures: ["revenue"] },
  chart: { type: "kpi", y: ["revenue"] },
};

const fields: DashboardDatasetFields[] = [
  {
    dataset: "orders",
    label: "orders",
    measures: [
      { name: "revenue", label: "Revenue" },
      { name: "orders", label: "Orders" },
    ],
    dimensions: [{ name: "region", label: "Region", type: "string", joined: false }],
    filters: [],
    timeField: true,
  },
];

function frame(props: { canEdit: boolean; fields?: DashboardDatasetFields[] }) {
  const onEdit = vi.fn();
  render(
    <DashboardTile tile={tile} busy={false} onEdit={onEdit} {...props}>
      <p>body</p>
    </DashboardTile>,
  );
  return onEdit;
}

const openMenu = (title = "Revenue") =>
  userEvent.click(screen.getByRole("button", { name: `Options for ${title}` }));

describe("a dashboard tile's menu", () => {
  it("offers Edit tile to an editor, and saves the change as update_tile", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({ rows: [{ revenue: 1200, orders: 4 }] })),
    );
    const onEdit = frame({ canEdit: true, fields });
    await openMenu();
    // The title is renamed and removed in the editor, not here too.
    expect(screen.queryByRole("menuitem", { name: /Rename|title/ })).toBeNull();
    await userEvent.click(screen.getByRole("menuitem", { name: "Edit tile" }));
    const form = screen.getByRole("form", { name: "Edit tile" });
    await userEvent.click(within(form).getByRole("button", { name: "Add measure" }));
    await userEvent.type(
      await screen.findByRole("combobox", { name: "Search measure fields" }),
      "Orders",
    );
    await userEvent.keyboard("{Enter}");
    await userEvent.click(within(form).getByRole("button", { name: "Save tile" }));
    expect(onEdit).toHaveBeenCalledWith({
      op: "update_tile",
      tileId: "t1",
      tile: {
        title: "Revenue",
        dataset: "orders",
        query: { measures: ["revenue", "orders"] },
        chart: { type: "kpi", y: ["revenue", "orders"] },
      },
    });
  });

  it("has no Edit tile without a field catalog, and no menu for a viewer", async () => {
    frame({ canEdit: true });
    await openMenu();
    expect(screen.getByRole("menuitem", { name: "Duplicate" })).toBeTruthy();
    expect(screen.queryByRole("menuitem", { name: "Edit tile" })).toBeNull();
    cleanup();
    frame({ canEdit: false, fields });
    expect(screen.queryByRole("button", { name: "Options for Revenue" })).toBeNull();
  });
});

const byMonth: AnalysisTile = {
  id: "t2",
  title: "Revenue by month",
  dataset: "orders",
  query: { measures: ["revenue"], by: "month" },
  chart: { type: "line", x: "period", y: ["revenue"] },
};

function frameTile(shown: AnalysisTile) {
  const onEdit = vi.fn();
  render(
    <DashboardTile tile={shown} canEdit busy={false} onEdit={onEdit}>
      <p>body</p>
    </DashboardTile>,
  );
  return onEdit;
}

describe("a dashboard tile's actions", () => {
  it("are to edit, duplicate or remove it: its chart and comparison are in the editor", async () => {
    const onEdit = vi.fn();
    render(
      <DashboardTile tile={byMonth} canEdit busy={false} fields={fields} onEdit={onEdit}>
        <p>body</p>
      </DashboardTile>,
    );
    expect(screen.queryByRole("button", { name: /^Chart:/ })).toBeNull();
    await openMenu("Revenue by month");
    const menu = screen.getByRole("menu");
    expect(
      within(menu)
        .getAllByRole("menuitem")
        .map((item) => item.textContent),
    ).toEqual(["Edit tile", "Duplicate", "Remove"]);
    expect(within(menu).queryByRole("menuitemradio")).toBeNull();
    await userEvent.click(within(menu).getByRole("menuitem", { name: "Remove" }));
    expect(onEdit).toHaveBeenCalledWith({ op: "remove_tile", tileId: "t2" });
  });

  it("spans its stored width, and names its dataset in the menu rather than under the title", async () => {
    frameTile({ ...byMonth, layout: { w: 3, h: 2 } });
    const section = screen.getByRole("region", { name: "Revenue by month" });
    expect(section.className).toContain("@3xl:col-span-3");
    expect(within(section).queryByText("orders")).toBeNull();
    await openMenu("Revenue by month");
    expect(screen.getByRole("menu").textContent).toContain("From orders");
  });
});

describe("resizing a tile by its corner", () => {
  const chart: AnalysisTile = {
    ...tile,
    query: { dimensions: ["region"], measures: ["revenue"] },
    chart: { type: "bar", x: "region", y: ["revenue"] },
  };
  const drag = (handle: Element, dy: number) => {
    handle.dispatchEvent(
      new PointerEvent("pointerdown", { bubbles: true, clientX: 100, clientY: 100 }),
    );
    window.dispatchEvent(new PointerEvent("pointermove", { clientX: 100, clientY: 100 + dy }));
  };
  const release = (dy: number) =>
    window.dispatchEvent(new PointerEvent("pointerup", { clientX: 100, clientY: 100 + dy }));

  it("shows the new size as an outline while dragging, and saves only a change", async () => {
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
      x: 0,
      y: 0,
      left: 0,
      top: 0,
      right: 400,
      bottom: 300,
      width: 400,
      height: 300,
      toJSON: () => ({}),
    } as DOMRect);
    const onEdit = vi.fn();
    const { container } = render(
      <DashboardTile tile={chart} canEdit busy={false} onEdit={onEdit}>
        <p>body</p>
      </DashboardTile>,
    );
    const handle = container.querySelector(".cursor-nwse-resize")!;
    const { act } = await import("@testing-library/react");
    act(() => drag(handle, 100));
    const outline = container.querySelector('[data-slot="tile-resize-frame"]') as HTMLElement;
    expect(outline).toBeTruthy();
    expect(outline.textContent).toMatch(/· \d+px$/);
    // The tile keeps its size until let go; the outline is 100px taller than it.
    expect(outline.style.height).toBe("400px");
    // Back where it started: nothing to save.
    act(() => {
      window.dispatchEvent(new PointerEvent("pointermove", { clientX: 100, clientY: 100 }));
      release(0);
    });
    expect(container.querySelector('[data-slot="tile-resize-frame"]')).toBeNull();
    expect(onEdit).not.toHaveBeenCalled();
    // Taller, then let go: the new height saves.
    act(() => {
      drag(handle, 100);
      release(100);
    });
    expect(onEdit).toHaveBeenCalledWith(
      expect.objectContaining({ op: "set_tile_layout", tileId: "t1" }),
    );
    vi.restoreAllMocks();
  });
});

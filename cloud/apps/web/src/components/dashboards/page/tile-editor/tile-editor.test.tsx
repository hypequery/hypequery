// @vitest-environment jsdom
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render as renderUi,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { AnswerSource } from "@hypequery/embed/internal/ui";
import type { AnalysisTile } from "@/lib/analyses/document";
import type { DashboardDatasetFields } from "@/lib/dashboards/field-catalog";
import type { DashboardDatasetFilters } from "@/lib/dashboards/tile-query";
import {
  AddTileButton,
  TileEditor,
  DashboardSourceProvider,
} from "@hypequery/embed/internal/dashboard";
import type { ReactNode } from "react";
import { cloudDashboardSource } from "../cloud-source";

// The editor previews and lists values through the page's dashboard source.
const cloud = cloudDashboardSource(true);
const render = (ui: ReactNode) =>
  renderUi(ui, {
    wrapper: ({ children }) => (
      <DashboardSourceProvider source={cloud}>{children}</DashboardSourceProvider>
    ),
  });

afterEach(cleanup);
// Radix Select needs these, and jsdom has neither.
beforeAll(() => {
  HTMLElement.prototype.hasPointerCapture = () => false;
  HTMLElement.prototype.releasePointerCapture = () => {};
  HTMLElement.prototype.scrollIntoView = () => {};
});

const fields: DashboardDatasetFields[] = [
  {
    dataset: "orders",
    label: "orders",
    measures: [
      { name: "revenue", label: "Revenue", format: { kind: "currency", currency: "USD" } },
      { name: "orders", label: "Orders", description: "Orders booked, net of cancellations" },
    ],
    dimensions: [
      { name: "region", label: "Region", type: "string", joined: false },
      { name: "createdAt", label: "Created", type: "timestamp", joined: false },
      { name: "customer.segment", label: "Segment (customer)", type: "string", joined: true },
    ],
    filters: ["region"],
    timeField: true,
  },
  {
    dataset: "customers",
    label: "customers",
    measures: [{ name: "customerCount", label: "Customers" }],
    dimensions: [{ name: "segment", label: "Segment", type: "string", joined: false }],
    filters: [],
    timeField: false,
  },
];

function source() {
  const runQuery = vi.fn<AnswerSource["runQuery"]>(async () => [
    { region: "EMEA", revenue: 1200 },
    { region: "AMER", revenue: 900 },
  ]);
  return { runQuery };
}

const user = () => userEvent.setup({ delay: null });
const chartTypes = () =>
  within(screen.getByRole("group", { name: "Chart type" }))
    .getAllByRole("button")
    .map((button) => button.getAttribute("aria-label"));
/** The picked fields' chips in a sentence row, by their remove buttons. */
const chips = (row: string) =>
  within(screen.getByRole("group", { name: row }))
    .queryAllByRole("button", { name: /^Remove / })
    .map((button) => button.getAttribute("aria-label")!.replace(/^Remove /, ""));
/** Opens "+ Measure" or "+ Group" and lists what it offers, by label. */
async function offered(actor: ReturnType<typeof user>, adder: "measure" | "group") {
  await actor.click(screen.getByRole("button", { name: `Add ${adder}` }));
  const list = await screen.findByRole("listbox");
  return within(list)
    .queryAllByRole("option")
    .map((option) => option.querySelector("span.block")!.textContent);
}
async function addField(actor: ReturnType<typeof user>, adder: "measure" | "group", label: string) {
  await actor.click(screen.getByRole("button", { name: `Add ${adder}` }));
  await actor.type(await screen.findByRole("combobox", { name: `Search ${adder} fields` }), label);
  await actor.keyboard("{Enter}");
}

describe("the tile editor", { timeout: 20_000 }, () => {
  const open = (props: Partial<Parameters<typeof TileEditor>[0]> = {}) =>
    render(
      <TileEditor
        open
        onOpenChange={() => {}}
        fields={fields}
        source={source()}
        onSave={vi.fn()}
        {...props}
      />,
    );

  it("offers the dataset's fields by label, joined ones under their relationship", async () => {
    const actor = user();
    open();
    expect(await offered(actor, "measure")).toEqual(["Revenue", "Orders"]);
    await actor.keyboard("{Escape}");
    await actor.click(screen.getByRole("button", { name: "Add group" }));
    const list = await screen.findByRole("listbox");
    expect(within(list).getByRole("group", { name: "Customer" }).textContent).toBe(
      "CustomerSegment",
    );
    // No raw names beside the labels.
    expect(list.textContent).not.toContain("createdAt");
    expect(list.textContent).not.toContain("(customer)");
  });

  it("picks a measure from the search, by label, raw name or description", async () => {
    const actor = user();
    open();
    await actor.click(screen.getByRole("button", { name: "Add measure" }));
    const search = await screen.findByRole("combobox", { name: "Search measure fields" });
    await actor.type(search, "booked");
    expect(within(screen.getByRole("listbox")).getAllByRole("option")).toHaveLength(1);
    await actor.clear(search);
    await actor.type(search, "rev");
    await actor.click(screen.getByRole("option", { name: /Revenue/ }));
    expect(chips("Measures")).toEqual(["Revenue"]);
    // A picked field isn't offered again.
    expect(await offered(actor, "measure")).toEqual(["Orders"]);
  });

  it("moves through the list with the arrow keys and picks with enter", async () => {
    const actor = user();
    open();
    await actor.click(screen.getByRole("button", { name: "Add group" }));
    const search = await screen.findByRole("combobox", { name: "Search group fields" });
    await actor.keyboard("{ArrowDown}{ArrowDown}");
    const active = search.getAttribute("aria-activedescendant")!;
    expect(document.getElementById(active)!.textContent).toContain("Segment");
    await actor.keyboard("{Enter}");
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(chips("Group by")).toEqual(["Segment (Customer)"]);
  });

  it("removes a picked field with its chip", async () => {
    const actor = user();
    open();
    await addField(actor, "measure", "Revenue");
    await addField(actor, "group", "Region");
    expect(chartTypes()).toEqual([
      "Line",
      "Area",
      "Bar",
      "Pie",
      "Donut",
      "Funnel",
      "Pivot table",
      "Table",
    ]);
    await actor.click(screen.getByRole("button", { name: "Remove Region" }));
    expect(chips("Group by")).toEqual([]);
    expect(chips("Measures")).toEqual(["Revenue"]);
    expect(chartTypes()).toEqual(["Number", "Table"]);
  });

  it("shows only the chart types the rules allow, and no dataset or grain it can't use", async () => {
    const actor = user();
    open({ fields: [fields[1]!] });
    // One dataset: nothing to choose. No time field: no grain.
    expect(screen.queryByRole("combobox", { name: "Dataset" })).toBeNull();
    expect(screen.queryByRole("group", { name: "Time grain" })).toBeNull();
    expect(screen.queryByRole("group", { name: "Chart type" })).toBeNull();
    await addField(actor, "measure", "Customers");
    expect(chartTypes()).toEqual(["Number", "Table"]);
    await addField(actor, "group", "Segment");
    expect(chartTypes()).toEqual([
      "Line",
      "Area",
      "Bar",
      "Pie",
      "Donut",
      "Funnel",
      "Pivot table",
      "Table",
    ]);
  });

  it("starts afresh on another dataset", async () => {
    const actor = user();
    open();
    await addField(actor, "measure", "Revenue");
    await actor.click(screen.getByRole("combobox", { name: "Dataset" }));
    await actor.click(await screen.findByRole("option", { name: "customers" }));
    expect(chips("Measures")).toEqual([]);
    expect(await offered(actor, "measure")).toEqual(["Customers"]);
  });

  it("saves the tile chat would build, after previewing it with the same runner", async () => {
    const actor = user();
    const onSave = vi.fn();
    const rows = source();
    render(<AddTileButton fields={fields} source={rows} onAdd={(tile) => onSave(tile)} />);
    await actor.click(screen.getByRole("button", { name: "Add tile" }));
    await addField(actor, "measure", "Revenue");
    await addField(actor, "group", "Region");
    // Bars order themselves and take a Top N; only a table has the query's own order and rows.
    expect(screen.queryByRole("button", { name: /More options/ })).toBeNull();
    await actor.click(screen.getByRole("button", { name: "Table" }));
    await actor.click(screen.getByRole("button", { name: /More options/ }));
    await actor.click(screen.getByRole("combobox", { name: "Sort by" }));
    await actor.click(await screen.findByRole("option", { name: "Revenue" }));
    await actor.type(screen.getByRole("textbox", { name: "Row limit" }), "10");
    expect(await screen.findByText("EMEA")).toBeTruthy();
    expect(rows.runQuery).toHaveBeenLastCalledWith(
      "orders",
      {
        dimensions: ["region"],
        measures: ["revenue"],
        orderBy: [{ field: "revenue", direction: "desc" }],
        limit: 10,
      },
      expect.anything(),
    );
    await actor.click(
      within(screen.getByRole("form", { name: "Add tile" })).getByRole("button", {
        name: "Add tile",
      }),
    );
    expect(onSave).toHaveBeenCalledWith({
      title: "Revenue by Region",
      dataset: "orders",
      query: {
        dimensions: ["region"],
        measures: ["revenue"],
        orderBy: [{ field: "revenue", direction: "desc" }],
        limit: 10,
      },
      chart: { type: "table" },
    });
    await waitFor(() => expect(screen.queryByRole("form", { name: "Add tile" })).toBeNull());
  });

  it("has one sort for a table, and one Top N for a chart, whichever way each was saved", async () => {
    const actor = user();
    const onSave = vi.fn();
    const table: AnalysisTile = {
      id: "t",
      title: "T",
      dataset: "orders",
      query: { measures: ["revenue"], dimensions: ["region"] },
      chart: { type: "table", table: { sort: { field: "region", direction: "asc" } } },
    };
    open({ initial: table, onSave });
    expect(screen.getByRole("combobox", { name: "Sort by" }).textContent).toBe("Region");
    await actor.click(screen.getByRole("combobox", { name: "Sort by" }));
    await actor.click(await screen.findByRole("option", { name: "Revenue" }));
    await actor.click(screen.getByRole("button", { name: "Save tile" }));
    // The table's own sort would win over the one just picked.
    expect(onSave.mock.calls[0]![0].chart.table ?? {}).not.toHaveProperty("sort");
    expect(onSave.mock.calls[0]![0].query.orderBy).toEqual([
      { field: "revenue", direction: "asc" },
    ]);

    cleanup();
    open({
      initial: {
        ...table,
        chart: { type: "bar", x: "region", y: ["revenue"], display: { topN: 8 } },
      },
      onSave,
    });
    const top = screen.getByRole("group", { name: "Top values" });
    expect((within(top).getByRole("textbox") as HTMLInputElement).value).toBe("8");
    await actor.click(within(top).getByRole("button", { name: "Remove top values" }));
    await actor.click(screen.getByRole("button", { name: "Save tile" }));
    expect(onSave.mock.calls[1]![0].chart.display ?? {}).not.toHaveProperty("topN");
  });

  it("asks before closing with changes, and closes at once without any", async () => {
    const actor = user();
    const onSave = vi.fn();
    render(<AddTileButton fields={fields} source={source()} onAdd={onSave} />);
    const start = () => actor.click(screen.getByRole("button", { name: "Add tile" }));
    await start();
    await actor.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("form", { name: "Add tile" })).toBeNull());
    await start();
    await addField(actor, "measure", "Revenue");
    await actor.keyboard("{Escape}");
    await actor.click(await screen.findByRole("button", { name: "Apply changes" }));
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    await start();
    await addField(actor, "measure", "Revenue");
    await actor.keyboard("{Escape}");
    await actor.click(await screen.findByRole("button", { name: "Discard changes" }));
    await waitFor(() => expect(screen.queryByRole("form", { name: "Add tile" })).toBeNull());
    expect(onSave).toHaveBeenCalledTimes(1);
  });

  it("never queries an empty tile", async () => {
    const rows = source();
    open({ source: rows });
    expect(screen.getByText("Pick a measure or a dimension to see the tile.")).toBeTruthy();
    expect((screen.getByRole("button", { name: "Add tile" }) as HTMLButtonElement).disabled).toBe(
      true,
    );
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(rows.runQuery).not.toHaveBeenCalled();
  });

  it("pre-fills an existing tile, hides timestamps under a grain and keeps its format", async () => {
    const actor = user();
    const onSave = vi.fn();
    const tile: AnalysisTile = {
      id: "t1",
      title: "Revenue",
      dataset: "orders",
      query: { measures: ["revenue"], dimensions: ["createdAt"] },
      chart: { type: "line", y: ["revenue"], format: { kind: "currency", currency: "USD" } },
    };
    open({ initial: tile, onSave });
    expect((screen.getByRole("textbox", { name: "Title" }) as HTMLInputElement).value).toBe(
      "Revenue",
    );
    expect(chips("Measures")).toEqual(["Revenue"]);
    expect(chips("Group by")).toEqual(["Created"]);
    await actor.click(screen.getByRole("button", { name: "Month" }));
    // A grain groups by time, so a timestamp can't be a group too.
    expect(chips("Group by")).toEqual([]);
    expect(await offered(actor, "group")).toEqual(["Region", "Segment"]);
    await actor.keyboard("{Escape}");
    expect(screen.getByRole("button", { name: "Month" }).getAttribute("aria-pressed")).toBe("true");
    expect(chartTypes()).toEqual([
      "Line",
      "Area",
      "Bar",
      "Pie",
      "Donut",
      "Funnel",
      "Pivot table",
      "Table",
    ]);
    expect(screen.getByRole("button", { name: "Line" }).getAttribute("aria-pressed")).toBe("true");
    await actor.click(screen.getByRole("button", { name: "Save tile" }));
    expect(onSave).toHaveBeenCalledWith({
      title: "Revenue",
      dataset: "orders",
      query: { measures: ["revenue"], by: "month" },
      chart: {
        type: "line",
        x: "period",
        y: ["revenue"],
        formats: { revenue: { kind: "currency", currency: "USD" } },
      },
    });
  });

  it("names a broken tile's missing field as a red chip and saves once it is replaced", async () => {
    const actor = user();
    const onSave = vi.fn();
    const rows = source();
    const tile: AnalysisTile = {
      id: "t3",
      title: "Margin by region",
      dataset: "orders",
      query: { dimensions: ["region"], measures: ["margin"] },
      chart: { type: "bar", x: "region", y: ["margin"] },
    };
    open({ initial: tile, source: rows, onSave });
    expect(screen.getByRole("note").textContent).toContain("Published no longer has margin");
    expect(
      within(screen.getByRole("group", { name: "Measures" })).getByText("margin"),
    ).toBeTruthy();
    const save = screen.getByRole("button", { name: "Save tile" }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    await actor.click(screen.getByRole("button", { name: "Remove margin" }));
    await addField(actor, "measure", "Orders");
    expect(screen.queryByRole("note")).toBeNull();
    await actor.click(save);
    expect(onSave.mock.lastCall?.[0]).toMatchObject({
      query: { dimensions: ["region"], measures: ["orders"] },
      chart: { type: "bar", x: "region", y: ["orders"] },
    });
    expect(rows.runQuery.mock.calls.every(([, query]) => !query.measures?.includes("margin"))).toBe(
      true,
    );
  });
  const regionTable: AnalysisTile = {
    id: "t4",
    title: "Revenue by region",
    dataset: "orders",
    query: { dimensions: ["region"], measures: ["revenue"] },
    chart: { type: "table" },
  };

  it("keeps Apply disabled and pending while it saves, so a second click saves nothing", async () => {
    let finish: (saved: boolean) => void = () => {};
    const onSave = vi.fn(() => new Promise<boolean>((resolve) => (finish = resolve)));
    open({ initial: regionTable, onSave, saveLabel: "Show" });
    const apply = screen.getByRole("button", { name: "Show" }) as HTMLButtonElement;
    // Two clicks in one go, before the form re-renders: one save.
    act(() => {
      fireEvent.submit(apply.form!);
      fireEvent.submit(apply.form!);
    });
    await act(async () => {});
    expect(onSave).toHaveBeenCalledTimes(1);
    expect(apply.disabled).toBe(true);
    expect(apply.getAttribute("aria-busy")).toBe("true");
    // A save that didn't go through frees Apply to try again.
    await act(async () => finish(false));
    expect(apply.disabled).toBe(false);
    expect(screen.getByText("The tile didn't save. Try again.")).toBeTruthy();
  });

  it("frees Apply again when the save throws", async () => {
    const onSave = vi.fn(async () => {
      throw new Error("offline");
    });
    open({ initial: regionTable, onSave, saveLabel: "Show" });
    const apply = screen.getByRole("button", { name: "Show" }) as HTMLButtonElement;
    await act(async () => fireEvent.click(apply));
    expect(apply.disabled).toBe(false);
    expect(screen.getByText("The tile didn't save. Try again.")).toBeTruthy();
  });

  it("keeps the last preview, dimmed, while an edit settles and reruns, then swaps", async () => {
    const actor = user();
    const answers: ((rows: Record<string, unknown>[]) => void)[] = [];
    const runQuery = vi.fn<AnswerSource["runQuery"]>(
      () => new Promise((resolve) => answers.push(resolve)),
    );
    open({ initial: regionTable, source: { runQuery } });
    const preview = screen.getByRole("region", { name: "Preview" });
    // The first load: a skeleton, then the rows.
    expect(within(preview).getByRole("status", { name: "Running the query" })).toBeTruthy();
    await waitFor(() => expect(answers).toHaveLength(1));
    await act(async () => answers[0]!([{ region: "EMEA", revenue: 1200 }]));
    const frame = preview.querySelector<HTMLElement>("[data-slot=result-frame]")!;
    expect(frame.dataset.state).toBe("ready");

    await addField(actor, "measure", "Orders");
    // At once, and through the settle and the rerun: the old rows, dimmed, never a blank.
    expect(frame.dataset.state).toBe("loading");
    expect(frame.textContent).toContain("EMEA");
    await waitFor(() => expect(answers).toHaveLength(2));
    expect(preview.querySelector("[data-slot=result-frame]")).toBe(frame);
    expect(frame.dataset.state).toBe("loading");
    expect(frame.textContent).toContain("EMEA");
    expect(within(preview).queryByRole("status", { name: "Running the query" })).toBeNull();

    await act(async () => answers[1]!([{ region: "AMER", revenue: 900, orders: 4 }]));
    expect(frame.dataset.state).toBe("ready");
    expect(frame.textContent).toContain("AMER");
    expect(frame.textContent).not.toContain("EMEA");
  });
  it("names and colours each series in one row, and hides a lone series' name", async () => {
    const actor = user();
    const tile: AnalysisTile = {
      id: "t5",
      title: "Revenue and orders by region",
      dataset: "orders",
      query: { dimensions: ["region"], measures: ["revenue", "orders"] },
      chart: { type: "bar", x: "region", y: ["revenue", "orders"] },
    };
    const onSave = vi.fn();
    open({ initial: tile, onSave });
    await actor.click(screen.getByRole("tab", { name: "Display" }));
    const series = screen.getByRole("group", { name: "Series" });
    const shownAs = within(series).getByRole("textbox", {
      name: "Revenue shown as",
    }) as HTMLInputElement;
    expect(shownAs.value).toBe("Revenue");
    expect(within(series).getByRole("textbox", { name: "Orders shown as" })).toBeTruthy();
    expect(within(series).getByLabelText("Colour for Revenue")).toBeTruthy();
    expect(screen.queryByRole("group", { name: "Series colours" })).toBeNull();
    // The measures are named in the series rows, not again under Names.
    expect(screen.queryByRole("textbox", { name: "Name for Revenue" })).toBeNull();
    await actor.clear(shownAs);
    await actor.type(shownAs, "Sales");
    await actor.click(screen.getByRole("button", { name: "Save tile" }));
    expect(onSave.mock.lastCall?.[0].chart.labels).toEqual({ revenue: "Sales" });
    cleanup();

    open({
      initial: {
        ...tile,
        query: { ...tile.query, measures: ["revenue"] },
        chart: { type: "bar", x: "region", y: ["revenue"] },
      },
    });
    await actor.click(screen.getByRole("tab", { name: "Display" }));
    const lone = screen.getByRole("group", { name: "Series" });
    // One series' name shows only in its tooltip: no box for it until it has one.
    expect(within(lone).queryByRole("textbox")).toBeNull();
    expect(within(lone).getByLabelText("Colour for Revenue")).toBeTruthy();
  });

  describe("measures", () => {
    const catalog = [
      {
        dataset: "orders",
        dateFilter: null,
        filters: [
          {
            name: "region",
            label: "Region",
            operators: ["eq", "in"] as const,
            type: "string" as const,
            field: "region",
          },
        ],
        countMeasure: null,
      },
    ];
    const emea = {
      kind: "comparison",
      operator: "eq",
      left: { kind: "reference", name: "region" },
      right: { kind: "literal", value: "EMEA" },
    } as const;
    const tile = (query: AnalysisTile["query"]): AnalysisTile => ({
      id: "t1",
      title: "Revenue and orders",
      dataset: "orders",
      query,
      chart: { type: "bar", x: "region", y: ["revenue", "orders"] },
    });
    const save = (actor: ReturnType<typeof user>) =>
      actor.click(
        within(screen.getByRole("form", { name: "Edit tile" })).getByRole("button", {
          name: "Save tile",
        }),
      );

    it("draws two measures on one chart when asked, though their units differ", async () => {
      const actor = user();
      const onSave = vi.fn();
      open({
        initial: tile({ dimensions: ["region"], measures: ["revenue", "orders"] }),
        onSave,
      });
      const layout = screen.getByRole("group", { name: "Draw measures" });
      // Revenue is dollars and orders a count: drawn apart unless asked otherwise.
      await waitFor(() =>
        expect(
          within(layout)
            .getByRole("button", { name: "Separate charts" })
            .getAttribute("aria-pressed"),
        ).toBe("true"),
      );
      await actor.click(within(layout).getByRole("button", { name: "Same chart" }));
      // On one chart, orders take the right axis by themselves, and their buttons say so.
      const axis = screen.getByRole("group", { name: "Orders axis" });
      expect(
        within(axis).getByRole("button", { name: "Right axis" }).getAttribute("aria-pressed"),
      ).toBe("true");
      await save(actor);
      expect(onSave.mock.calls[0]![0].chart.layout).toBe("overlay");
    });

    it("gives a measure its own filter from its chip", async () => {
      const actor = user();
      const onSave = vi.fn();
      open({
        initial: tile({ dimensions: ["region"], measures: ["revenue", "orders"] }),
        catalog,
        onSave,
      });
      await actor.click(screen.getByRole("button", { name: "Filter Orders" }));
      expect(chips("Measures")).toEqual(["Revenue"]);
      expect(screen.getByRole("toolbar", { name: "Conditions on Orders" })).toBeTruthy();
      // With no condition yet it is still plain Orders, and can be added again unfiltered.
      await save(actor);
      expect(onSave.mock.calls[0]![0].query).toEqual({
        dimensions: ["region"],
        measures: ["revenue", "orders"],
      });
    });

    it("opens a filtered measure with its condition, and saves it back", async () => {
      const actor = user();
      const onSave = vi.fn();
      const query = {
        dimensions: ["region"],
        measures: ["orders"],
        calculations: [{ name: "orders_where_1", filter: { measure: "orders", where: [emea] } }],
      };
      open({ initial: tile(query), catalog, onSave });
      expect(screen.getByRole("group", { name: "Filtered Orders" })).toBeTruthy();
      expect(
        within(screen.getByRole("toolbar", { name: "Conditions on Orders" })).getByText(/EMEA/),
      ).toBeTruthy();
      await save(actor);
      expect(onSave.mock.calls[0]![0].query).toEqual(query);
      expect(onSave.mock.calls[0]![0].chart.labels).toMatchObject({
        orders_where_1: "Orders (Region is “EMEA”)",
      });
    });
  });

  describe("save as a measure", () => {
    const catalog = [
      {
        dataset: "orders",
        dateFilter: null,
        filters: [
          {
            name: "region",
            label: "Region",
            operators: ["eq", "in"] as const,
            type: "string" as const,
            field: "region",
          },
        ],
        countMeasure: null,
      },
    ];
    const emea = {
      kind: "comparison",
      operator: "eq",
      left: { kind: "reference", name: "region" },
      right: { kind: "literal", value: "EMEA" },
    } as const;
    const tile = (query: AnalysisTile["query"]): AnalysisTile => ({
      id: "t1",
      title: "Revenue and orders",
      dataset: "orders",
      query,
      chart: { type: "bar", x: "region", y: ["revenue", "orders"] },
    });

    it("hands a filtered measure to the host as a measure with its conditions", async () => {
      const actor = user();
      const onSaveAsMeasure = vi.fn();
      open({
        initial: tile({
          dimensions: ["region"],
          measures: ["orders"],
          calculations: [{ name: "orders_where_1", filter: { measure: "orders", where: [emea] } }],
        }),
        catalog,
        onSaveAsMeasure,
      });
      await actor.click(
        within(screen.getByRole("group", { name: "Filtered Orders" })).getByRole("button", {
          name: /^Options for /,
        }),
      );
      await actor.click(await screen.findByRole("button", { name: "Save as a measure" }));
      expect(onSaveAsMeasure).toHaveBeenCalledWith({
        dataset: "orders",
        name: "orders_where_1",
        label: "Orders (Region is “EMEA”)",
        description: "Orders (Region is “EMEA”)",
        from: { kind: "filter", measure: "orders", where: [emea] },
      });
      // Its options close, for the host's dialog.
      expect(screen.queryByRole("button", { name: "Save as a measure" })).toBeNull();
    });

    it("hands a ratio of the dataset's own measures to the host as a formula", async () => {
      const actor = user();
      const onSaveAsMeasure = vi.fn();
      const formula = { op: "divide", args: ["revenue", "orders"] } as const;
      open({
        initial: tile({
          dimensions: ["region"],
          measures: ["revenue", "orders"],
          calculations: [{ name: "revenue_vs_orders", formula }],
        }),
        onSaveAsMeasure,
      });
      await actor.click(screen.getByRole("button", { name: "Change Revenue / Orders" }));
      await actor.click(await screen.findByRole("button", { name: "Save as a measure" }));
      expect(onSaveAsMeasure).toHaveBeenCalledWith(
        expect.objectContaining({
          dataset: "orders",
          name: "revenue_vs_orders",
          from: { kind: "formula", formula },
        }),
      );
    });

    it("greys it, saying why, on a ratio of a filtered measure", async () => {
      const actor = user();
      open({
        initial: tile({
          dimensions: ["region"],
          measures: ["revenue"],
          calculations: [
            { name: "orders_where_1", filter: { measure: "orders", where: [emea] } },
            {
              name: "per_emea_order",
              formula: { op: "divide", args: ["revenue", "orders_where_1"] },
            },
          ],
        }),
        catalog,
        onSaveAsMeasure: vi.fn(),
      });
      await actor.click(screen.getByRole("button", { name: /^Change Revenue \/ / }));
      const button = await screen.findByRole("button", { name: "Save as a measure" });
      expect(button).toHaveProperty("disabled", true);
      expect(button.getAttribute("title")).toBe(
        "Save Orders (Region is “EMEA”) as a measure first.",
      );
    });

    it("isn't offered without a host that saves measures", async () => {
      const actor = user();
      open({
        initial: tile({
          dimensions: ["region"],
          measures: ["revenue", "orders"],
          calculations: [
            { name: "revenue_vs_orders", formula: { op: "divide", args: ["revenue", "orders"] } },
          ],
        }),
      });
      await actor.click(screen.getByRole("button", { name: "Change Revenue / Orders" }));
      await screen.findByRole("dialog", { name: /Change Revenue/ });
      expect(screen.queryByRole("button", { name: "Save as a measure" })).toBeNull();
    });
  });

  describe("tile filter groups", () => {
    const option = (name: string, label: string) => ({
      name,
      label,
      operators: ["eq", "neq", "in", "notIn"] as const,
      type: "string" as const,
      field: name,
    });
    const catalog = [
      {
        dataset: "orders",
        dateFilter: null,
        filters: [option("plan", "Plan"), option("country", "Country"), option("device", "Device")],
        countMeasure: null,
      },
    ];
    // The data model declares them, so a tile filtered by them can save.
    const declared = fields.map((entry, index) =>
      index === 0 ? { ...entry, filters: ["region", "plan", "country", "device"] } : entry,
    );
    const eq = (name: string, value: string) => ({
      kind: "comparison" as const,
      operator: "eq" as const,
      left: { kind: "reference" as const, name },
      right: { kind: "literal" as const, value },
    });
    const tile = (filters?: AnalysisTile["query"]["filters"]): AnalysisTile => ({
      id: "t1",
      title: "Revenue by region",
      dataset: "orders",
      query: { dimensions: ["region"], measures: ["revenue"], ...(filters ? { filters } : {}) },
      chart: { type: "bar", x: "region", y: ["revenue"] },
    });
    const save = (actor: ReturnType<typeof user>) =>
      actor.click(
        within(screen.getByRole("form", { name: "Edit tile" })).getByRole("button", {
          name: "Save tile",
        }),
      );
    /** Picks a field from a field menu's trigger, types a value and closes its list. */
    async function condition(
      actor: ReturnType<typeof user>,
      trigger: HTMLElement,
      field: string,
      value: string,
    ) {
      await actor.click(trigger);
      await actor.click(
        within(await screen.findByRole("listbox", { name: "Fields" })).getByRole("option", {
          name: field,
        }),
      );
      await actor.type(await screen.findByLabelText(`Search ${field} values`), `${value}{Enter}`);
      await actor.click(screen.getByRole("button", { name: "Done" }));
    }
    const toolbar = () => screen.getByRole("toolbar", { name: "Tile filters" });

    it("builds plan is Pro or country is US, and saves it as one or", async () => {
      const actor = user();
      const onSave = vi.fn();
      open({ initial: tile(), fields: declared, catalog, onSave });
      await actor.click(screen.getByRole("tab", { name: /^Filters/ }));
      const add = () => within(toolbar()).getByRole("button", { name: /^Filter/ });
      await condition(actor, add(), "Plan", "Pro");
      // One condition: nothing to match all or any of yet.
      expect(screen.queryByRole("group", { name: "Tile filters match" })).toBeNull();
      await condition(actor, add(), "Country", "US");
      const match = screen.getByRole("group", { name: "Tile filters match" });
      expect(within(match).getByRole("button", { name: "All" }).getAttribute("aria-pressed")).toBe(
        "true",
      );
      await actor.click(within(match).getByRole("button", { name: "Any" }));
      expect(within(toolbar()).getAllByText("or")).toHaveLength(1);
      await save(actor);
      expect(onSave.mock.calls[0]![0].query.filters).toEqual([
        { kind: "logical", operator: "or", operands: [eq("plan", "Pro"), eq("country", "US")] },
      ]);
    });

    it("reopens a saved or as chips that still edit", async () => {
      const actor = user();
      const onSave = vi.fn();
      open({
        initial: tile([
          { kind: "logical", operator: "or", operands: [eq("plan", "Pro"), eq("country", "US")] },
        ]),
        fields: declared,
        catalog,
        onSave,
      });
      await actor.click(screen.getByRole("tab", { name: /^Filters/ }));
      // Chips, not the read-only text a group used to be.
      expect(within(toolbar()).getByRole("group", { name: "Plan filter" })).toBeTruthy();
      expect(within(toolbar()).getByRole("group", { name: "Country filter" })).toBeTruthy();
      expect(
        within(screen.getByRole("group", { name: "Tile filters match" }))
          .getByRole("button", { name: "Any" })
          .getAttribute("aria-pressed"),
      ).toBe("true");
      // "is not" negates a condition where the filter takes it.
      await actor.click(screen.getByRole("button", { name: "Country filter: condition is" }));
      await actor.click(await screen.findByRole("menuitemradio", { name: "is not" }));
      await save(actor);
      expect(onSave.mock.calls[0]![0].query.filters).toEqual([
        {
          kind: "logical",
          operator: "or",
          operands: [eq("plan", "Pro"), { ...eq("country", "US"), operator: "neq" }],
        },
      ]);
    });

    it("adds an any-of group beside a condition", async () => {
      const actor = user();
      const onSave = vi.fn();
      open({ initial: tile(), fields: declared, catalog, onSave });
      await actor.click(screen.getByRole("tab", { name: /^Filters/ }));
      await condition(
        actor,
        within(toolbar()).getByRole("button", { name: /^Filter/ }),
        "Plan",
        "Pro",
      );
      // A new group opens its field menu straight away.
      await actor.click(screen.getByRole("button", { name: "Add a filter group" }));
      await actor.click(
        within(await screen.findByRole("listbox", { name: "Fields" })).getByRole("option", {
          name: "Country",
        }),
      );
      await actor.type(await screen.findByLabelText("Search Country values"), "US{Enter}");
      await actor.click(screen.getByRole("button", { name: "Done" }));
      await condition(
        actor,
        screen.getByRole("button", { name: "Add a condition to group 1" }),
        "Device",
        "mobile",
      );
      const group = screen.getByRole("group", { name: "Filter group 1" });
      expect(within(group).getByRole("button", { name: "Any" }).getAttribute("aria-pressed")).toBe(
        "true",
      );
      await save(actor);
      expect(onSave.mock.calls[0]![0].query.filters).toEqual([
        eq("plan", "Pro"),
        {
          kind: "logical",
          operator: "or",
          operands: [eq("country", "US"), eq("device", "mobile")],
        },
      ]);
    });

    it("offers no groups for a measure's own filter", async () => {
      const actor = user();
      open({
        initial: {
          ...tile(),
          query: {
            dimensions: ["region"],
            measures: ["revenue"],
            calculations: [
              {
                name: "revenue_where_1",
                filter: { measure: "revenue", where: [eq("plan", "Pro"), eq("country", "US")] },
              },
            ],
          },
          chart: { type: "bar", x: "region", y: ["revenue_where_1"] },
        },
        catalog,
      });
      const conditions = await screen.findByRole("toolbar", { name: "Conditions on Revenue" });
      expect(within(conditions).getByRole("group", { name: "Plan filter" })).toBeTruthy();
      expect(within(conditions).queryByRole("button", { name: "Add a filter group" })).toBeNull();
      expect(screen.queryByRole("group", { name: "Conditions on Revenue match" })).toBeNull();
      await actor.click(screen.getByRole("tab", { name: /^Filters/ }));
      expect(screen.getByRole("button", { name: "Add a filter group" })).toBeTruthy();
    });
  });

  describe("calculations as a measure's options", { timeout: 40_000 }, () => {
    const tile = (
      query: AnalysisTile["query"],
      extra: Partial<AnalysisTile> = {},
    ): AnalysisTile => ({
      id: "t1",
      title: "Revenue",
      dataset: "orders",
      query,
      chart: { type: "line" },
      ...extra,
    });
    const save = (actor: ReturnType<typeof user>) =>
      actor.click(
        within(screen.getByRole("form", { name: "Edit tile" })).getByRole("button", {
          name: "Save tile",
        }),
      );
    const measureOptions = async (actor: ReturnType<typeof user>, label: string) => {
      await actor.click(screen.getByRole("button", { name: `Options for ${label}` }));
      return screen.findByRole("dialog", { name: `Options for ${label}` });
    };
    const option = (options: HTMLElement, row: string, name: string) =>
      within(within(options).getByRole("group", { name: row })).getByRole("button", {
        name,
      }) as HTMLButtonElement;
    const reasonFor = (control: HTMLElement) =>
      control.closest("span[title]")?.getAttribute("title") ?? "";
    const undated: DashboardDatasetFilters[] = [
      { dataset: "orders", filters: [], dateFilter: null, countMeasure: null },
    ];
    const dated = undated.map((entry) => ({ ...entry, dateFilter: "created" }));

    it("shows a measure as a rolling window in its place, changes it, previews and saves it", async () => {
      const actor = user();
      const onSave = vi.fn();
      const rows = source();
      open({
        initial: tile({ measures: ["revenue"], by: "month" }),
        source: rows,
        onSave,
      });
      const options = await measureOptions(actor, "Revenue");
      await actor.click(option(options, "Show as", "Rolling"));
      const amount = await screen.findByRole("textbox", { name: "How many" });
      await actor.clear(amount);
      await actor.type(amount, "6");
      expect(screen.getByRole("button", { name: "Options for Revenue" }).textContent).toBe(
        "Revenue · 6-month rolling",
      );
      const calculations = [
        {
          name: "revenue_trailing",
          window: { measure: "revenue", trailing: { amount: 6, unit: "month" } },
        },
      ];
      await waitFor(() =>
        expect(rows.runQuery).toHaveBeenLastCalledWith(
          "orders",
          { measures: ["revenue"], by: "month", calculations },
          expect.anything(),
        ),
      );
      await actor.keyboard("{Escape}");
      await save(actor);
      const saved = onSave.mock.calls[0]![0] as AnalysisTile;
      expect(saved.query).toEqual({ measures: ["revenue"], by: "month", calculations });
      // The window is drawn instead of Revenue, not beside it.
      expect(saved.chart.y).toEqual(["revenue_trailing"]);
      expect(saved.chart.labels).toMatchObject({
        revenue_trailing: "Revenue (6-month rolling)",
      });
    });

    it("compares a chart along time as a whole, over its date range", async () => {
      const actor = user();
      const onSave = vi.fn();
      open({ initial: tile({ measures: ["revenue"], by: "month" }), catalog: dated, onSave });
      const options = await measureOptions(actor, "Revenue");
      await actor.click(option(options, "Compare", "Previous year"));
      // One option at a time: the others wait, saying why.
      expect(reasonFor(option(options, "Show as", "Rolling"))).toBe("Set Compare to None first.");
      await actor.keyboard("{Escape}");
      await save(actor);
      const saved = onSave.mock.calls[0]![0] as AnalysisTile;
      // The dashboard's date range decides what it reads back to, so the query is saved as it was.
      expect(saved.compare).toBe("previous-year");
      expect(saved.query).not.toHaveProperty("calculations");
      expect(saved.chart.y).toEqual(["revenue"]);
    });

    it("compares a table's measure on its own, with the period before", async () => {
      const actor = user();
      const onSave = vi.fn();
      open({
        initial: tile({ measures: ["revenue"], by: "month" }, { chart: { type: "table" } }),
        onSave,
      });
      const options = await measureOptions(actor, "Revenue");
      await actor.click(option(options, "Compare", "Previous month"));
      await actor.keyboard("{Escape}");
      await save(actor);
      expect(onSave.mock.calls[0]![0]).not.toHaveProperty("compare");
      expect(onSave.mock.calls[0]![0].query.calculations).toEqual([
        { name: "vs_previous", compare: { to: "previousPeriod", measures: ["revenue"] } },
      ]);
    });

    it("says why an option needs a time grain", async () => {
      const actor = user();
      open({ initial: tile({ dimensions: ["region"], measures: ["revenue"] }) });
      const options = await measureOptions(actor, "Revenue");
      expect(option(options, "Show as", "Running").disabled).toBe(true);
      expect(reasonFor(option(options, "Show as", "Running"))).toContain("Needs a time grain");
      expect(reasonFor(option(options, "Compare", "Previous period"))).toContain(
        "Needs a time grain",
      );
      expect(option(options, "Show as", "% of total").disabled).toBe(false);
    });

    it("divides by a measure that isn't picked, without drawing it or making it a chip", async () => {
      const actor = user();
      const onSave = vi.fn();
      open({
        initial: tile(
          { dimensions: ["region"], measures: ["revenue"] },
          { chart: { type: "bar" } },
        ),
        onSave,
      });
      await actor.click(screen.getByRole("button", { name: "Add measure" }));
      await actor.click(await screen.findByRole("button", { name: "Ratio of two measures" }));
      expect(chips("Measures")).toEqual(["Revenue", "Revenue / Orders"]);
      await actor.keyboard("{Escape}");
      await save(actor);
      const saved = onSave.mock.calls[0]![0] as AnalysisTile;
      expect(saved.query).toEqual({
        dimensions: ["region"],
        measures: ["revenue", "orders"],
        calculations: [
          { name: "revenue_vs_orders", formula: { op: "divide", args: ["revenue", "orders"] } },
        ],
      });
      expect(saved.chart.y).toEqual(["revenue", "revenue_vs_orders"]);
      // Reopened, Orders still only feeds the ratio.
      cleanup();
      open({ initial: saved });
      expect(chips("Measures")).toEqual(["Revenue", "Revenue / Orders"]);
    });

    it("adds a difference of two measures from + Measure and sorts by it", async () => {
      const actor = user();
      const onSave = vi.fn();
      open({
        initial: tile(
          { dimensions: ["region"], measures: ["revenue", "orders"] },
          {
            chart: { type: "bar" },
          },
        ),
        onSave,
      });
      await actor.click(screen.getByRole("button", { name: "Add measure" }));
      await actor.click(await screen.findByRole("button", { name: "Ratio of two measures" }));
      expect(chips("Measures")).toEqual(["Revenue", "Orders", "Revenue / Orders"]);
      // Its options open at once.
      await actor.click(await screen.findByRole("combobox", { name: "Operation" }));
      await actor.click(await screen.findByRole("option", { name: "minus" }));
      expect(chips("Measures")).toEqual(["Revenue", "Orders", "Revenue − Orders"]);
      await actor.keyboard("{Escape}");
      await actor.click(screen.getByRole("button", { name: /More options/ }));
      await actor.click(screen.getByRole("combobox", { name: "Sort by" }));
      await actor.click(await screen.findByRole("option", { name: "Revenue − Orders" }));
      await save(actor);
      expect(onSave.mock.calls[0]![0].query).toEqual({
        dimensions: ["region"],
        measures: ["revenue", "orders"],
        orderBy: [{ field: "revenue_vs_orders", direction: "desc" }],
        calculations: [
          { name: "revenue_vs_orders", formula: { op: "subtract", args: ["revenue", "orders"] } },
        ],
      });
    });

    it("opens a saved share as Revenue's option, keeps chat's formula as a chip, and saves both unchanged", async () => {
      const actor = user();
      const onSave = vi.fn();
      const query: AnalysisTile["query"] = {
        dimensions: ["region"],
        measures: ["revenue"],
        calculations: [
          { name: "revenue_share", share: { measure: "revenue" } },
          { name: "rounded", formula: { op: "round", args: ["revenue", 2] } },
        ],
      };
      open({ initial: tile(query, { chart: { type: "bar" } }), onSave });
      expect(screen.getByRole("button", { name: "Options for Revenue" }).textContent).toBe(
        "Revenue · % of total",
      );
      // A free-form formula chat wrote can be removed, not changed here.
      expect(chips("Measures")).toEqual(["Revenue", "Formula rounded"]);
      expect(screen.queryByRole("button", { name: "Change Formula rounded" })).toBeNull();
      await save(actor);
      expect(onSave.mock.calls[0]![0].query).toEqual(query);
      onSave.mockClear();
      const options = await measureOptions(actor, "Revenue");
      await actor.click(option(options, "Show as", "Value"));
      await actor.keyboard("{Escape}");
      await save(actor);
      expect(onSave.mock.calls[0]![0].query).toEqual({
        dimensions: ["region"],
        measures: ["revenue"],
        calculations: [{ name: "rounded", formula: { op: "round", args: ["revenue", 2] } }],
      });
    });

    it("sets a chart saved as compared to None, then to the previous year", async () => {
      const actor = user();
      const onSave = vi.fn();
      open({
        initial: tile({ measures: ["revenue"], by: "month" }, { compare: "previous-period" }),
        catalog: dated,
        onSave,
      });
      expect(screen.getByRole("button", { name: "Options for Revenue" }).textContent).toBe(
        "Revenue · vs previous period",
      );
      // Saved as it is, it stays compared.
      await save(actor);
      expect(onSave.mock.calls[0]![0].compare).toBe("previous-period");
      const options = await measureOptions(actor, "Revenue");
      await actor.click(option(options, "Compare", "None"));
      await save(actor);
      expect(onSave.mock.calls[1]![0]).not.toHaveProperty("compare");
      await actor.click(option(await measureOptions(actor, "Revenue"), "Compare", "Previous year"));
      await save(actor);
      expect(onSave.mock.calls[2]![0].compare).toBe("previous-year");
      expect(onSave.mock.calls[2]![0].query).not.toHaveProperty("calculations");
    });

    it("compares a number with the range before, where its dataset has a date range", async () => {
      const actor = user();
      const onSave = vi.fn();
      const number = tile({ measures: ["revenue"] }, { chart: { type: "kpi" } });
      open({ initial: number, catalog: dated, onSave });
      const options = await measureOptions(actor, "Revenue");
      await actor.click(option(options, "Compare", "Previous year"));
      await save(actor);
      expect(onSave.mock.calls[0]![0].compare).toBe("previous-year");
      expect(onSave.mock.calls[0]![0].query).not.toHaveProperty("calculations");
      cleanup();
      open({ initial: number, catalog: undated });
      const without = await measureOptions(actor, "Revenue");
      expect(option(without, "Compare", "Previous period").disabled).toBe(true);
      expect(reasonFor(option(without, "Compare", "Previous period"))).toContain("date range");
    });
  });
});

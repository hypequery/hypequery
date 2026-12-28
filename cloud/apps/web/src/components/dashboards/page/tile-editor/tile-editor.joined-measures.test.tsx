// @vitest-environment jsdom
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { cleanup, render as renderUi, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import type { AnswerSource } from "@hypequery/embed/internal/ui";
import { DashboardSourceProvider, TileEditor } from "@hypequery/embed/internal/dashboard";
import type { AnalysisTile } from "@/lib/analyses/document";
import type { DashboardDatasetFields } from "@/lib/dashboards/field-catalog";
import { cloudDashboardSource } from "../cloud-source";

/*
 * Measures through a relationship: a related dataset's measure, e.g.
 * a customer's lifetime value beside an order's revenue, picked like any
 * other, but never filtered or calculated on, which Core refuses.
 */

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

// As `dashboardFieldCatalog` lists it: the joined measure after the dataset's own.
const fields: DashboardDatasetFields[] = [
  {
    dataset: "orders",
    label: "orders",
    measures: [
      { name: "revenue", label: "Revenue", format: { kind: "currency", currency: "USD" } },
      {
        name: "customer.lifetimeValue",
        label: "Lifetime value (customer)",
        description: "Everything the customer has spent",
        format: { kind: "currency", currency: "USD" },
        joined: true,
      },
    ],
    dimensions: [
      { name: "region", label: "Region", type: "string", joined: false },
      { name: "createdAt", label: "Created", type: "timestamp", joined: false },
      { name: "customer.segment", label: "Segment (customer)", type: "string", joined: true },
    ],
    filters: ["region"],
    timeField: true,
  },
];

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

function source() {
  return {
    runQuery: vi.fn<AnswerSource["runQuery"]>(async () => [
      { region: "EMEA", "customer.lifetimeValue": 5400 },
      { region: "AMER", "customer.lifetimeValue": 3100 },
    ]),
  };
}

const user = () => userEvent.setup({ delay: null });
const chips = (row: string) =>
  within(screen.getByRole("group", { name: row }))
    .queryAllByRole("button", { name: /^Remove / })
    .map((button) => button.getAttribute("aria-label")!.replace(/^Remove /, ""));
const tile = (query: AnalysisTile["query"]): AnalysisTile => ({
  id: "t1",
  title: "Lifetime value by region",
  dataset: "orders",
  query,
  chart: { type: "bar", x: "region", y: query.measures ? [...query.measures] : [] },
});
const save = (actor: ReturnType<typeof user>, form: string, button: string) =>
  actor.click(
    within(screen.getByRole("form", { name: form })).getByRole("button", { name: button }),
  );

describe("measures through a relationship in the tile editor", { timeout: 40_000 }, () => {
  it("lists one under its relationship, picks it, previews and saves it", async () => {
    const actor = user();
    const onSave = vi.fn();
    const rows = source();
    render(
      <TileEditor open onOpenChange={() => {}} fields={fields} source={rows} onSave={onSave} />,
    );
    await actor.click(screen.getByRole("button", { name: "Add measure" }));
    const list = await screen.findByRole("listbox");
    // Under "Customer", without the catalog's "(customer)" suffix.
    expect(within(list).getByRole("group", { name: "Customer" }).textContent).toContain(
      "Lifetime value",
    );
    expect(list.textContent).not.toContain("(customer)");
    await actor.click(within(list).getByRole("option", { name: /Lifetime value/ }));
    expect(chips("Measures")).toEqual(["Lifetime value (Customer)"]);

    await actor.click(screen.getByRole("button", { name: "Add group" }));
    await actor.type(
      await screen.findByRole("combobox", { name: "Search group fields" }),
      "Region",
    );
    await actor.keyboard("{Enter}");
    await waitFor(() =>
      expect(rows.runQuery).toHaveBeenLastCalledWith(
        "orders",
        { dimensions: ["region"], measures: ["customer.lifetimeValue"] },
        expect.anything(),
      ),
    );
    // The preview draws its rows: a table shows them as text.
    await actor.click(screen.getByRole("button", { name: "Table" }));
    expect(await screen.findByText("EMEA")).toBeTruthy();

    await save(actor, "Add tile", "Add tile");
    expect(onSave).toHaveBeenCalledTimes(1);
    const saved = onSave.mock.calls[0]![0];
    expect(saved.query).toEqual({ dimensions: ["region"], measures: ["customer.lifetimeValue"] });
    expect(saved.dataset).toBe("orders");
  });

  it("reopens a saved tile with it, ready to save again unchanged", async () => {
    const actor = user();
    const onSave = vi.fn();
    const query = { dimensions: ["region"], measures: ["revenue", "customer.lifetimeValue"] };
    render(
      <TileEditor
        open
        onOpenChange={() => {}}
        fields={fields}
        source={source()}
        initial={tile(query)}
        onSave={onSave}
      />,
    );
    expect(chips("Measures")).toEqual(["Revenue", "Lifetime value (Customer)"]);
    // Nothing reads as missing from Published.
    expect(screen.queryByText(/not on Published/)).toBeNull();
    await save(actor, "Edit tile", "Save tile");
    expect(onSave.mock.calls[0]![0].query).toEqual(query);
  });

  it("greys out its own filter, and the calculations on it, saying why", async () => {
    const actor = user();
    render(
      <TileEditor
        open
        onOpenChange={() => {}}
        fields={fields}
        catalog={catalog}
        source={source()}
        initial={tile({ measures: ["revenue", "customer.lifetimeValue"], by: "month" })}
        onSave={vi.fn()}
      />,
    );
    const filterJoined = screen.getByRole("button", {
      name: "Filter Lifetime value (Customer)",
    }) as HTMLButtonElement;
    expect(filterJoined.disabled).toBe(true);
    expect(
      (screen.getByRole("button", { name: "Filter Revenue" }) as HTMLButtonElement).disabled,
    ).toBe(false);

    // Revenue's own options take a window; the joined measure's are greyed, saying why.
    await actor.click(screen.getByRole("button", { name: "Options for Revenue" }));
    const own = await screen.findByRole("dialog", { name: "Options for Revenue" });
    expect(
      within(within(own).getByRole("group", { name: "Show as" })).getByRole("button", {
        name: "Rolling",
      }),
    ).toHaveProperty("disabled", false);
    await actor.keyboard("{Escape}");
    await actor.click(
      screen.getByRole("button", { name: "Options for Lifetime value (Customer)" }),
    );
    const joined = await screen.findByRole("dialog", {
      name: "Options for Lifetime value (Customer)",
    });
    for (const name of ["Running", "Rolling", "% of total"]) {
      const option = within(within(joined).getByRole("group", { name: "Show as" })).getByRole(
        "button",
        { name },
      );
      expect(option).toHaveProperty("disabled", true);
      expect(option.closest("span[title]")?.getAttribute("title")).toContain(
        "Measures from a related dataset can't be calculated on",
      );
    }
    await actor.keyboard("{Escape}");
    // A ratio needs two of the dataset's own measures.
    await actor.click(screen.getByRole("button", { name: "Add measure" }));
    const ratio = await screen.findByRole("button", { name: "Ratio of two measures" });
    expect(ratio).toHaveProperty("disabled", true);
    // Revenue is its only measure of its own: a ratio needs two.
    expect(ratio.closest("span[title]")?.getAttribute("title")).toBe(
      "Needs two measures of this dataset's own.",
    );
  });
});

// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { useState } from "react";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { DashboardFilterOption } from "@/lib/dashboards/tile-query";
import type { DashboardViewState } from "@hypequery/embed/internal/dashboard-lib/view-state";
import { FilterBar, type FilterValue } from "@hypequery/embed/internal/dashboard";

afterEach(cleanup);

const carrier: DashboardFilterOption = {
  name: "carrier",
  label: "Carrier",
  operators: ["eq", "neq", "in", "notIn"],
  type: "string",
  field: "carrier",
};
const amount: DashboardFilterOption = {
  name: "amount",
  label: "Amount",
  operators: ["gt", "between"],
  type: "number",
  field: null,
};
const values: FilterValue[] = [
  { value: "DPD", count: 1284 },
  { value: "UPS", count: 3902 },
  { value: "DHL Freight", count: 214 },
];
const empty: DashboardViewState = { filters: [], dateRange: null };

/** The bar with its view held as the page holds it; every view change is recorded. */
function setup(
  initial: DashboardViewState = empty,
  defaults: DashboardViewState = empty,
  pinned: readonly string[] = [],
  more: { options?: DashboardFilterOption[] } = {},
) {
  const options = more.options ?? [carrier, amount];
  const changes: DashboardViewState[] = [];
  const loadValues = vi.fn(async () => values);
  function Harness() {
    const [view, setView] = useState(initial);
    return (
      <FilterBar
        view={view}
        defaults={defaults}
        groups={[{ dataset: "shipments", options }]}
        options={options}
        dateApplies
        brokenFilters={[]}
        loadValues={loadValues}
        now={new Date("2026-10-27T12:00:00Z")}
        saving={false}
        onViewChange={(next) => {
          changes.push(next);
          setView(next);
        }}
        pinned={pinned}
      />
    );
  }
  render(<Harness />);
  return { changes, loadValues, user: userEvent.setup() };
}

const last = <T,>(list: T[]) => list[list.length - 1];

describe("the filter bar", () => {
  it("shows a dashboard's pinned filters on the bar, dashed until a value is picked", async () => {
    const { changes, user } = setup(empty, empty, ["carrier", "unknown"]);
    const chip = screen.getByRole("group", { name: "Carrier filter" });
    expect(chip.className).toContain("border-dashed");
    expect(chip.textContent).toContain("Pick a value");
    // A pinned name no tile's dataset declares has no chip.
    expect(screen.queryByRole("group", { name: /unknown/i })).toBeNull();
    // An empty pin filters nothing, so there's nothing to clear.
    expect(screen.queryByRole("button", { name: "Clear" })).toBeNull();
    await user.click(
      within(chip).getByRole("button", { name: "Carrier filter: value Pick a value" }),
    );
    await user.click(await screen.findByRole("option", { name: /DPD/ }));
    expect(last(changes)).toMatchObject({ filters: [{ filter: "carrier", value: "DPD" }] });
    expect(screen.getByRole("group", { name: "Carrier filter" }).className).not.toContain(
      "border-dashed",
    );
  });

  it("suggests a removed pinned filter first in the Filter menu, and Clear brings it back", async () => {
    const { user } = setup(empty, empty, ["carrier"]);
    const chip = screen.getByRole("group", { name: "Carrier filter" });
    await user.click(within(chip).getByRole("button", { name: /Remove/ }));
    expect(screen.queryByRole("group", { name: "Carrier filter" })).toBeNull();
    await user.click(screen.getByRole("button", { name: /^Filter/ }));
    const suggested = await screen.findByRole("group", { name: "Suggested" });
    expect(
      within(suggested)
        .getAllByRole("option")
        .map((option) => option.textContent),
    ).toEqual(["Carrier"]);
    await user.keyboard("{Escape}");
    await user.click(screen.getByRole("button", { name: "Clear" }));
    expect(screen.getByRole("group", { name: "Carrier filter" })).toBeTruthy();
  });

  it("adds a chip from the field menu, dashed until a value is picked", async () => {
    const { changes, user } = setup();
    await user.click(screen.getByRole("button", { name: /^Filter/ }));
    await user.click(await screen.findByRole("option", { name: "Carrier" }));
    const chip = screen.getByRole("group", { name: "Carrier filter" });
    expect(chip.className).toContain("border-dashed");
    expect(changes).toHaveLength(0);
    await user.click(await screen.findByRole("option", { name: /DPD/ }));
    expect(last(changes)).toEqual({
      filters: [{ filter: "carrier", operator: "eq", value: "DPD" }],
      dateRange: null,
    });
    expect(chip.className).not.toContain("border-dashed");
  });

  it("lists values with their counts, and Space toggles one and keeps the list open", async () => {
    const { changes, user } = setup();
    await user.keyboard("f");
    await user.click(await screen.findByRole("option", { name: "Carrier" }));
    const list = await screen.findByRole("listbox", { name: "Carrier values" });
    expect(within(list).getByRole("option", { name: /UPS/ }).textContent).toContain("3,902");
    await user.keyboard("{ArrowDown}");
    await user.keyboard(" ");
    await user.keyboard("{ArrowDown}");
    await user.keyboard(" ");
    expect(screen.getByRole("listbox", { name: "Carrier values" })).toBeTruthy();
    expect(last(changes)?.filters).toEqual([
      { filter: "carrier", operator: "in", value: ["DPD", "UPS"] },
    ]);
    expect(within(list).getByRole("option", { name: /UPS/ }).getAttribute("aria-selected")).toBe(
      "true",
    );
  });

  it("adds a typed value the list doesn't have", async () => {
    const { changes, user } = setup();
    await user.click(screen.getByRole("button", { name: /^Filter/ }));
    await user.click(await screen.findByRole("option", { name: "Carrier" }));
    await user.type(await screen.findByRole("searchbox", { name: "Search Carrier values" }), "GLS");
    await user.click(screen.getByRole("option", { name: /Add .GLS./ }));
    expect(last(changes)?.filters).toEqual([{ filter: "carrier", operator: "eq", value: "GLS" }]);
  });

  it("collapses three or more values to a count", () => {
    setup({
      filters: [{ filter: "carrier", operator: "in", value: ["DPD", "UPS", "GLS"] }],
      dateRange: null,
    });
    expect(screen.getByRole("button", { name: "Carrier filter: value 3 values" })).toBeTruthy();
  });

  it("changes the condition from its own menu", async () => {
    const { changes, user } = setup({
      filters: [{ filter: "carrier", operator: "eq", value: "DPD" }],
      dateRange: null,
    });
    await user.click(screen.getByRole("button", { name: "Carrier filter: condition is" }));
    await user.click(await screen.findByRole("menuitemradio", { name: "is not" }));
    expect(last(changes)?.filters).toEqual([{ filter: "carrier", operator: "neq", value: "DPD" }]);
  });

  it("opens the existing chip when its field is picked again", async () => {
    const { user } = setup({
      filters: [{ filter: "carrier", operator: "eq", value: "DPD" }],
      dateRange: null,
    });
    await user.click(screen.getByRole("button", { name: /^Filter/ }));
    await user.click(await screen.findByRole("option", { name: /Carrier/ }));
    expect(await screen.findByRole("listbox", { name: "Carrier values" })).toBeTruthy();
    expect(screen.getAllByRole("group", { name: "Carrier filter" })).toHaveLength(1);
  });

  it("removes a focused chip with ⌫, and esc returns focus to the chip", async () => {
    const { changes, user } = setup({
      filters: [{ filter: "carrier", operator: "eq", value: "DPD" }],
      dateRange: null,
    });
    const value = screen.getByRole("button", { name: "Carrier filter: value DPD" });
    await user.click(value);
    await screen.findByRole("listbox", { name: "Carrier values" });
    await user.keyboard("{Escape}");
    await waitFor(() => expect(document.activeElement).toBe(value));
    await user.keyboard("{Backspace}");
    expect(last(changes)?.filters).toEqual([]);
    expect(screen.queryByRole("group", { name: "Carrier filter" })).toBeNull();
  });

  it("clears every filter with ⇧F", async () => {
    const { changes, user } = setup({
      filters: [{ filter: "carrier", operator: "eq", value: "DPD" }],
      dateRange: { preset: "today" },
    });
    await user.keyboard("{Shift>}F{/Shift}");
    expect(last(changes)).toEqual(empty);
    expect(screen.queryByRole("group", { name: "Carrier filter" })).toBeNull();
  });

  it("takes bounds for comparisons, which can't be listed", async () => {
    const { changes, user } = setup();
    await user.click(screen.getByRole("button", { name: /^Filter/ }));
    await user.click(await screen.findByRole("option", { name: "Amount" }));
    await user.type(await screen.findByRole("textbox", { name: "Value" }), "100");
    await user.click(screen.getByRole("button", { name: "Apply" }));
    expect(last(changes)?.filters).toEqual([{ filter: "amount", operator: "gt", value: 100 }]);
  });

  it("applies dates only on Apply, from a preset or a calendar range", async () => {
    const { changes, user } = setup();
    await user.click(screen.getByRole("button", { name: /^Filter/ }));
    await user.click(await screen.findByRole("option", { name: "Date" }));
    await user.click(await screen.findByRole("option", { name: /Last quarter/ }));
    expect(changes).toHaveLength(0);
    await user.click(screen.getByRole("button", { name: "Apply" }));
    expect(last(changes)?.dateRange).toEqual({ from: "2026-07-01", to: "2026-09-30" });

    await user.click(screen.getByRole("button", { name: /^Date filter: value/ }));
    await user.click(await screen.findByRole("option", { name: /This quarter/ }));
    await user.click(screen.getByRole("button", { name: "Previous month" }));
    await user.click(screen.getByRole("button", { name: "September 7, 2026" }));
    await user.click(screen.getByRole("button", { name: "September 20, 2026" }));
    expect(changes).toHaveLength(1);
    await user.click(screen.getByRole("button", { name: "Apply" }));
    expect(last(changes)?.dateRange).toEqual({ from: "2026-09-07", to: "2026-09-20" });
  });

  it("offers Reset when the view differs from the default, and no Save without the right", async () => {
    const defaults: DashboardViewState = {
      filters: [{ filter: "carrier", operator: "eq", value: "DPD" }],
      dateRange: null,
    };
    const { changes, user } = setup(empty, defaults);
    expect(screen.queryByRole("button", { name: "Save as default view" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Reset" }));
    expect(last(changes)).toEqual(defaults);
    expect(screen.queryByRole("button", { name: "Reset" })).toBeNull();
    // Back at the default, which filters something: Clear, never beside Reset.
    expect(screen.getByRole("button", { name: "Clear" })).toBeTruthy();
  });

  it("offers one of Reset and Clear, never both", () => {
    const filtered: DashboardViewState = {
      filters: [{ filter: "carrier", operator: "eq", value: "UPS" }],
      dateRange: null,
    };
    setup(filtered, { ...empty, dateRange: { preset: "today" } });
    expect(screen.getByRole("button", { name: "Reset" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Clear" })).toBeNull();
    cleanup();
    // A default with nothing set has nothing to reset to.
    setup(filtered);
    expect(screen.getByRole("button", { name: "Clear" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Reset" })).toBeNull();
  });

  it("marks a chip whose condition its filter no longer takes, e.g. from an old link", () => {
    setup({ filters: [{ filter: "amount", operator: "lt", value: 5 }], dateRange: null });
    expect(screen.getByRole("group", { name: "Amount filter" }).getAttribute("title")).toMatch(
      /doesn't take this condition/,
    );
    cleanup();
    setup({ filters: [{ filter: "amount", operator: "gt", value: 5 }], dateRange: null });
    expect(screen.getByRole("group", { name: "Amount filter" }).getAttribute("title")).toBeNull();
  });

  it("picks Date with ↵ only while the search is empty or starts it", async () => {
    const { user } = setup();
    await user.keyboard("f");
    await user.type(await screen.findByRole("searchbox", { name: "Filter by" }), "a{Enter}");
    // "a" is in "Date" too, but the first field matching it is picked.
    expect(await screen.findByRole("listbox", { name: "Carrier values" })).toBeTruthy();
    await user.keyboard("{Escape}");
    await user.click(screen.getByRole("button", { name: /^Filter/ }));
    await user.type(await screen.findByRole("searchbox", { name: "Filter by" }), "da{Enter}");
    expect(await screen.findByRole("dialog", { name: "Date range" })).toBeTruthy();
  });

  it("doesn't pin a filter that takes no condition", () => {
    const bare: DashboardFilterOption = { ...carrier, name: "bare", label: "Bare", operators: [] };
    setup(empty, empty, ["bare"], { options: [carrier, bare] });
    expect(screen.queryByRole("group", { name: "Bare filter" })).toBeNull();
  });

  it("moves the date range from the date chip's menu, keeping it open", async () => {
    const { changes, user } = setup({
      filters: [],
      dateRange: { from: "2026-10-01", to: "2026-10-10" },
    });
    // Not on the bar itself any more.
    expect(screen.queryByRole("group", { name: "Move the date range" })).toBeNull();
    await user.click(screen.getByRole("button", { name: /^Date filter: value/ }));
    const move = await screen.findByRole("group", { name: "Move the date range" });
    await user.click(within(move).getByRole("button", { name: "Earlier" }));
    expect(last(changes)?.dateRange).toEqual({ from: "2026-09-21", to: "2026-09-30" });
    await user.click(
      within(await screen.findByRole("group", { name: "Move the date range" })).getByRole(
        "button",
        { name: "Later" },
      ),
    );
    expect(last(changes)?.dateRange).toEqual({ from: "2026-10-01", to: "2026-10-10" });
  });
});

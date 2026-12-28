// @vitest-environment jsdom
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { cleanup, render as renderUi, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import type { AnswerSource } from "@hypequery/embed/internal/ui";
import type { AnalysisTile, QueryFilter } from "@/lib/analyses/document";
import type { DashboardDatasetFields } from "@/lib/dashboards/field-catalog";
import type { DashboardDatasetFilters } from "@/lib/dashboards/tile-query";
import { TileEditor, DashboardSourceProvider } from "@hypequery/embed/internal/dashboard";
import { cloudDashboardSource } from "../cloud-source";

/**
 * A tile's own dates: a relative range ("last 90 days") or fixed
 * days on a timestamp filter, in the Filters tab, saved as Core's
 * `inDateRange` and reopened as a chip that still edits.
 */

const cloud = cloudDashboardSource(true);
const render = (ui: ReactNode) =>
  renderUi(ui, {
    wrapper: ({ children }) => (
      <DashboardSourceProvider source={cloud}>{children}</DashboardSourceProvider>
    ),
  });

afterEach(cleanup);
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
      { name: "revenue", label: "Revenue" },
      { name: "orders", label: "Orders" },
    ],
    dimensions: [
      { name: "region", label: "Region", type: "string", joined: false },
      { name: "createdAt", label: "Created", type: "timestamp", joined: false },
    ],
    filters: ["plan", "createdAt"],
    timeField: true,
  },
];
const catalog: DashboardDatasetFilters[] = [
  {
    dataset: "orders",
    dateFilter: "createdAt",
    countMeasure: null,
    filters: [
      { name: "plan", label: "Plan", operators: ["eq", "in"], type: "string", field: "plan" },
      {
        name: "createdAt",
        label: "Created",
        operators: ["gte", "lt"],
        type: "timestamp",
        field: "createdAt",
      },
    ],
  },
];

const inRange = (value: string): QueryFilter => ({
  kind: "comparison",
  operator: "inDateRange",
  left: { kind: "reference", name: "createdAt" },
  right: { kind: "literal", value },
});
const bound = (operator: "gte" | "lt", value: string): QueryFilter => ({
  kind: "comparison",
  operator,
  left: { kind: "reference", name: "createdAt" },
  right: { kind: "literal", value },
});
const pro: QueryFilter = {
  kind: "comparison",
  operator: "eq",
  left: { kind: "reference", name: "plan" },
  right: { kind: "literal", value: "Pro" },
};

const tile = (filters?: AnalysisTile["query"]["filters"]): AnalysisTile => ({
  id: "t1",
  title: "Revenue by region",
  dataset: "orders",
  query: { dimensions: ["region"], measures: ["revenue"], ...(filters ? { filters } : {}) },
  chart: { type: "bar", x: "region", y: ["revenue"] },
});

const user = () => userEvent.setup({ delay: null });
const toolbar = () => screen.getByRole("toolbar", { name: "Tile filters" });
const save = (actor: ReturnType<typeof user>) =>
  actor.click(
    within(screen.getByRole("form", { name: "Edit tile" })).getByRole("button", {
      name: "Save tile",
    }),
  );
/** Picks a range in the open date menu and applies it. */
async function pickRange(actor: ReturnType<typeof user>, range: string) {
  const ranges = await screen.findByRole("listbox", { name: "Date ranges" });
  await actor.click(within(ranges).getByRole("option", { name: range }));
  await actor.click(screen.getByRole("button", { name: "Apply" }));
}

describe("a tile's own dates", { timeout: 30_000 }, () => {
  function open(initial: AnalysisTile, extra: Partial<Parameters<typeof TileEditor>[0]> = {}) {
    const onSave = vi.fn();
    const runQuery = vi.fn<AnswerSource["runQuery"]>(async () => [
      { region: "EMEA", revenue: 1200 },
    ]);
    render(
      <TileEditor
        open
        onOpenChange={() => {}}
        fields={fields}
        catalog={catalog}
        initial={initial}
        source={{ runQuery }}
        onSave={onSave}
        {...extra}
      />,
    );
    return { onSave, runQuery };
  }

  it("adds a relative range on a timestamp filter, previews it as Core's range, and saves it", async () => {
    const actor = user();
    const { onSave, runQuery } = open(tile());
    await actor.click(screen.getByRole("tab", { name: /^Filters/ }));
    await actor.click(within(toolbar()).getByRole("button", { name: /^Filter/ }));
    await actor.click(
      within(await screen.findByRole("listbox", { name: "Fields" })).getByRole("option", {
        name: "Created",
      }),
    );
    // The date menu opens straight away, with the ranges a time axis takes and fixed days.
    const ranges = await screen.findByRole("listbox", { name: "Date ranges" });
    const offered = within(ranges)
      .getAllByRole("option")
      .map((option) => option.textContent);
    expect(offered).toEqual(
      expect.arrayContaining([
        "Last 90 days",
        "This quarter",
        "Year to date",
        "Previous month",
        "Last N…",
        "Fixed dates",
      ]),
    );
    await pickRange(actor, "Last 90 days");
    expect(
      within(toolbar()).getByRole("button", { name: "Created filter: value Last 90 days" }),
    ).toBeTruthy();
    // The preview runs it as saved: relative, for the executor to resolve.
    await waitFor(() =>
      expect(runQuery).toHaveBeenLastCalledWith(
        "orders",
        expect.objectContaining({ filters: [inRange("last 90 days")] }),
        expect.anything(),
      ),
    );
    await save(actor);
    expect(onSave.mock.calls[0]![0].query.filters).toEqual([inRange("last 90 days")]);
  });

  it("reopens a saved range as a chip that still edits, to Last N or fixed days", async () => {
    const actor = user();
    const { onSave } = open(tile([pro, inRange("this quarter")]));
    await actor.click(screen.getByRole("tab", { name: /^Filters/ }));
    const value = within(toolbar()).getByRole("button", {
      name: "Created filter: value This quarter",
    });
    await actor.click(value);
    const ranges = await screen.findByRole("listbox", { name: "Date ranges" });
    expect(
      within(ranges).getByRole("option", { name: "This quarter" }).getAttribute("aria-selected"),
    ).toBe("true");
    await actor.click(within(ranges).getByRole("option", { name: "Last N…" }));
    const count = screen.getByLabelText("Number of periods");
    await actor.clear(count);
    await actor.type(count, "6");
    await actor.click(
      within(screen.getByRole("group", { name: "Period" })).getByRole("button", { name: "weeks" }),
    );
    await actor.click(screen.getByRole("button", { name: "Apply" }));
    expect(
      within(toolbar()).getByRole("button", { name: "Created filter: value Last 6 weeks" }),
    ).toBeTruthy();
    await save(actor);
    expect(onSave.mock.calls[0]![0].query.filters).toEqual([pro, inRange("last 6 weeks")]);
  });

  it("saves fixed days as a gte and lt pair, and reopens them on the calendar", async () => {
    const actor = user();
    const january: QueryFilter = {
      kind: "logical",
      operator: "and",
      operands: [bound("gte", "2026-01-01"), bound("lt", "2026-02-01")],
    };
    const { onSave } = open(tile([january]));
    await actor.click(screen.getByRole("tab", { name: /^Filters/ }));
    await actor.click(
      within(toolbar()).getByRole("button", {
        name: "Created filter: value 2026-01-01 – 2026-01-31",
      }),
    );
    const ranges = await screen.findByRole("listbox", { name: "Date ranges" });
    expect(
      within(ranges).getByRole("option", { name: "Fixed dates" }).getAttribute("aria-selected"),
    ).toBe("true");
    const month = screen.getByRole("group", { name: "January 2026" });
    await actor.click(within(month).getByRole("button", { name: "January 5, 2026" }));
    await actor.click(within(month).getByRole("button", { name: "January 18, 2026" }));
    await actor.click(screen.getByRole("button", { name: "Apply" }));
    await save(actor);
    expect(onSave.mock.calls[0]![0].query.filters).toEqual([
      {
        kind: "logical",
        operator: "and",
        operands: [bound("gte", "2026-01-05"), bound("lt", "2026-01-19")],
      },
    ]);
  });

  it("puts a date condition inside an any-of group, and reopens it there", async () => {
    const actor = user();
    const { onSave } = open(tile());
    await actor.click(screen.getByRole("tab", { name: /^Filters/ }));
    await actor.click(screen.getByRole("button", { name: "Add a filter group" }));
    await actor.click(
      within(await screen.findByRole("listbox", { name: "Fields" })).getByRole("option", {
        name: "Created",
      }),
    );
    await pickRange(actor, "Previous month");
    await actor.click(screen.getByRole("button", { name: "Add a condition to group 1" }));
    await actor.click(
      within(await screen.findByRole("listbox", { name: "Fields" })).getByRole("option", {
        name: "Plan",
      }),
    );
    await actor.type(await screen.findByLabelText("Search Plan values"), "Pro{Enter}");
    await actor.click(screen.getByRole("button", { name: "Done" }));
    await save(actor);
    const filters: QueryFilter[] = [
      { kind: "logical", operator: "or", operands: [inRange("last month"), pro] },
    ];
    expect(onSave.mock.calls[0]![0].query.filters).toEqual(filters);
    cleanup();
    open(tile(filters));
    await actor.click(screen.getByRole("tab", { name: /^Filters/ }));
    // One or at the top reads as "any of" conditions, the date one still a chip.
    expect(
      within(screen.getByRole("group", { name: "Tile filters match" }))
        .getByRole("button", { name: "Any" })
        .getAttribute("aria-pressed"),
    ).toBe("true");
    await actor.click(
      within(toolbar()).getByRole("button", { name: "Created filter: value Previous month" }),
    );
    await pickRange(actor, "Year to date");
    expect(
      within(toolbar()).getByRole("button", { name: "Created filter: value Year to date" }),
    ).toBeTruthy();
  });

  it("applies or ignores every dashboard filter with one toggle, keeping chat's exceptions visible", async () => {
    const actor = user();
    const dashboardFilters = {
      view: { filters: [], dateRange: { preset: "last-30-days" as const } },
      pinned: ["region"],
      label: (name: string) => (name === "region" ? "Region" : name),
    };
    // Chat turned the date range and Region off one by one: both show, each removable.
    const { onSave } = open(
      { ...tile(), ignoreDateRange: true, ignoreFilters: ["region"] },
      { dashboardFilters },
    );
    await actor.click(screen.getByRole("tab", { name: /^Filters/ }));
    const toggle = screen.getByRole("group", { name: "Apply or ignore dashboard filters" });
    expect(within(toggle).getByRole("button", { name: "Apply" }).getAttribute("aria-pressed")).toBe(
      "true",
    );
    const except = screen.getByRole("group", { name: "Not applied" });
    await actor.click(within(except).getByRole("button", { name: "Remove Region" }));
    expect(
      within(screen.getByRole("group", { name: "Not applied" })).queryByRole("button", {
        name: "Remove Region",
      }),
    ).toBeNull();
    // Ignoring them all covers the one it still ignored, and any added later.
    await actor.click(within(toggle).getByRole("button", { name: "Ignore" }));
    expect(screen.queryByRole("group", { name: "Not applied" })).toBeNull();
    await save(actor);
    const saved = onSave.mock.calls[0]![0] as AnalysisTile;
    expect(saved.ignoreDashboardFilters).toBe(true);
    expect(saved.ignoreDateRange).toBeUndefined();
    expect(saved.ignoreFilters).toBeUndefined();
  });

  it("never offers a timestamp for a measure's own filter", async () => {
    const actor = user();
    open(tile());
    await actor.click(screen.getByRole("button", { name: "Filter Revenue" }));
    const conditions = screen.getByRole("toolbar", { name: "Conditions on Revenue" });
    await actor.click(within(conditions).getByRole("button", { name: /^Filter/ }));
    const offered = within(await screen.findByRole("listbox", { name: "Fields" }))
      .getAllByRole("option")
      .map((option) => option.textContent);
    expect(offered).toEqual(["Plan"]);
  });
});

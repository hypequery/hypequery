import { describe, expect, it } from "vitest";
import {
  defaultView,
  filtersAnything,
  readView,
  sameView,
  writeView,
  type DashboardViewState,
} from "@hypequery/embed/internal/dashboard-lib/view-state";

const defaults: DashboardViewState = {
  filters: [{ filter: "region", operator: "neq", value: "APAC" }],
  dateRange: { preset: "last-30-days" },
};

const roundTrip = (view: DashboardViewState, base = "") =>
  readView(new URLSearchParams(writeView(new URLSearchParams(base), view, defaults)), defaults);

describe("a dashboard view in the URL", () => {
  it("reproduces a view from its link, keeping value types and order", () => {
    const view: DashboardViewState = {
      filters: [
        { filter: "carrier", operator: "in", value: ["DHL, Freight", "DPD", 'Say "hi"'] },
        { filter: "amount", operator: "between", value: [10, 20.5] },
        { filter: "express", operator: "eq", value: true },
        { filter: "lane", operator: "notIn", value: [null] },
        { filter: "churned_at", operator: "isNotNull" },
      ],
      dateRange: { from: "2026-09-07", to: "2026-09-20" },
    };
    expect(roundTrip(view)).toEqual(view);
    expect(roundTrip({ filters: [], dateRange: { preset: "today" } })).toEqual({
      filters: [],
      dateRange: { preset: "today" },
    });
  });

  it("marks a view that filters nothing, so it isn't read as the default", () => {
    const query = writeView(new URLSearchParams(), { filters: [], dateRange: null }, defaults);
    expect(query).toBe("d=all");
    expect(readView(new URLSearchParams(query), defaults)).toEqual({
      filters: [],
      dateRange: null,
    });
  });

  it("leaves the URL plain for the default view and keeps other parameters", () => {
    expect(writeView(new URLSearchParams("tab=x&f.region=eq%3A1&d=all"), defaults, defaults)).toBe(
      "tab=x",
    );
    expect(readView(new URLSearchParams("tab=x"), defaults)).toBe(defaults);
    expect(
      writeView(new URLSearchParams("tab=x"), { filters: [], dateRange: null }, defaults),
    ).toBe("tab=x&d=all");
  });

  it("drops garbage instead of failing", () => {
    const params = new URLSearchParams();
    params.append("f.region", "eq:not json");
    params.append("f.bad name", 'eq:"x"');
    params.append("f.carrier", 'like:"x"');
    params.append("f.amount", "between:[1]");
    params.append("f.status", 'eq:["a"]');
    params.append("f.tier", "in:[]");
    params.append("f.long", `eq:"${"x".repeat(300)}"`);
    params.append("f.plan", 'eq:"pro"');
    params.append("f.plan", 'eq:"free"');
    params.set("d", "2026-13-01..2026-13-02");
    expect(readView(params, defaults)).toEqual({
      filters: [{ filter: "plan", operator: "eq", value: "pro" }],
      dateRange: null,
    });
    expect(readView(new URLSearchParams("d=yesterday"), defaults).dateRange).toBeNull();
  });

  it("keeps at most ten filters", () => {
    const params = new URLSearchParams();
    for (let index = 0; index < 12; index++) params.append(`f.f${index}`, 'eq:"x"');
    expect(readView(params, defaults).filters).toHaveLength(10);
  });
});

describe("comparing views", () => {
  it("compares what they filter, not how the objects were built", () => {
    expect(
      sameView(
        {
          filters: [{ value: "APAC", operator: "neq", filter: "region" }] as never,
          dateRange: { preset: "last-30-days" },
        },
        defaults,
      ),
    ).toBe(true);
    expect(sameView({ ...defaults, dateRange: null }, defaults)).toBe(false);
  });

  it("reads the document's saved filters as the default view", () => {
    expect(defaultView({ filters: [] })).toEqual({ filters: [], dateRange: null });
    expect(filtersAnything({ filters: [], dateRange: null })).toBe(false);
    expect(filtersAnything(defaults)).toBe(true);
  });
});

describe("a link from when the dashboard compared every tile", () => {
  it("drops its comparison: tiles compare themselves", () => {
    expect(readView(new URLSearchParams("c=previous-year&d=all"), defaults)).toEqual({
      filters: [],
      dateRange: null,
    });
    // On its own, it isn't a view: the default shows.
    expect(readView(new URLSearchParams("c=previous-year"), defaults)).toBe(defaults);
  });
});

describe("an any-of group in the URL", () => {
  const view: DashboardViewState = {
    filters: [
      { filter: "region", operator: "eq", value: "EMEA" },
      {
        any: [
          { filter: "plan", operator: "eq", value: "Pro" },
          { filter: "country", operator: "in", value: ["US", "CA"] },
          { filter: "churned_at", operator: "isNull" },
        ],
      },
      { filter: "amount", operator: "gt", value: 10 },
    ],
    dateRange: null,
  };

  it("survives a reload, in place among the other filters", () => {
    const query = writeView(new URLSearchParams(), view, defaults);
    expect(new URLSearchParams(query).getAll("g")).toEqual([
      '[["plan","eq","Pro"],["country","in",["US","CA"]],["churned_at","isNull"]]',
    ]);
    expect(roundTrip(view)).toEqual(view);
  });

  it("is dropped whole when any condition in it doesn't read", () => {
    const read = (group: string) =>
      readView(new URLSearchParams({ g: group, d: "all" }), defaults).filters;
    expect(read('[["plan","eq","Pro"],["country","eq",["US","CA"]]]')).toEqual([]);
    expect(read('[["plan","eq","Pro"],["country","nope","US"]]')).toEqual([]);
    expect(read("[]")).toEqual([]);
    expect(read("not json")).toEqual([]);
    expect(read('[["plan","eq","Pro"]]')).toEqual([
      { any: [{ filter: "plan", operator: "eq", value: "Pro" }] },
    ]);
  });

  it("differs from the same conditions without the group", () => {
    const flat: DashboardViewState = {
      filters: [
        { filter: "plan", operator: "eq", value: "Pro" },
        { filter: "country", operator: "eq", value: "US" },
      ],
      dateRange: null,
    };
    const grouped: DashboardViewState = {
      filters: [{ any: flat.filters as never }],
      dateRange: null,
    };
    expect(sameView(flat, grouped)).toBe(false);
    expect(sameView(grouped, { ...grouped })).toBe(true);
  });
});

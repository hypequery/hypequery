import { describe, expect, it } from "vitest";
import { CHART_KINDS, offers } from "./kinds";
import { chartAsType, chartTypesFor, encodingFor } from "./shape";
import { CHART_TYPES } from "./types";

describe("chart kinds", () => {
  it("describe every chart type, under its own name", () => {
    for (const type of CHART_TYPES) expect(CHART_KINDS[type].type).toBe(type);
  });

  it("always offer a table, and nothing but a table without a measure", () => {
    expect(chartTypesFor({ dimensions: ["region"] })).toEqual(["table"]);
    for (const query of [
      { measures: ["a"] },
      { measures: ["a"], dimensions: ["b", "c"], by: "day" },
    ])
      expect(chartTypesFor(query)).toContain("table");
  });

  it("count a filtered measure as a measure, so it can be charted on its own", () => {
    const filtered = {
      name: "accounts_where_1",
      filter: { measure: "accounts", where: [] },
    };
    expect(chartTypesFor({ dimensions: ["country"], calculations: [filtered] })).toContain("bar");
  });

  it("say which options the editor offers each type", () => {
    expect(offers("bar", "orientation")).toBe(true);
    expect(offers("line", "orientation")).toBe(false);
    expect(offers("table", "table")).toBe(true);
  });
});

describe("encoding", () => {
  const query = { measures: ["revenue"], dimensions: ["region", "plan"] };
  it("keeps the spec's axis and split when they are the query's fields", () => {
    expect(encodingFor("bar", query, { x: "plan", series: "region" })).toEqual({
      x: "plan",
      series: "region",
    });
    expect(encodingFor("bar", query, { x: "nope" })).toEqual({ x: "region", series: "plan" });
  });

  it("runs a newly added time grain along x, and gives a type only the fields it lays out", () => {
    expect(
      encodingFor("line", { ...query, dimensions: ["region"], by: "month" }, { x: "region" }),
    ).toEqual({
      x: "period",
      series: "region",
    });
    expect(encodingFor("pie", { measures: ["revenue"], dimensions: ["plan"] })).toEqual({
      x: "plan",
    });
    expect(encodingFor("kpi", { measures: ["revenue"] })).toEqual({});
  });

  it("draws a comparison as a number's change when switched to one (AN-V1)", () => {
    const spec = {
      type: "line" as const,
      x: "period",
      y: ["revenue", "revenue_previous"],
      previous: { revenue_previous: { of: "revenue", period: "previous month" } },
    };
    const query = {
      measures: ["revenue"],
      by: "month",
      calculations: [{ name: "mom", compare: { to: "previousPeriod", measures: ["revenue"] } }],
    };
    expect(chartAsType(spec, query, "kpi").y).toEqual(["revenue"]);
    expect(chartAsType(spec, query, "bar").y).toEqual(["revenue", "revenue_previous"]);
    expect(chartTypesFor(query)).toContain("kpi");
    expect(chartTypesFor({ measures: ["revenue"], by: "month" })).not.toContain("kpi");
  });
});

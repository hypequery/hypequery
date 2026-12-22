// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ChartSpec } from "../../protocol";
import { AnswerChart } from "./answer-chart";
import { columnTotals, sortRows } from "./tables";
import { chartData } from "./data";
import { chartAsType, chartTypesFor } from "../../charts";
import { rowsToCsv, rowsToXlsx, zipStored } from "./export";
import { partsOf } from "./parts";

afterEach(cleanup);

describe("chart types for a query", () => {
  it("offers what each shape can draw", () => {
    expect(chartTypesFor({ dimensions: ["region"] })).toEqual(["table"]);
    expect(chartTypesFor({ measures: ["revenue"] })).toEqual(["kpi", "table"]);
    expect(chartTypesFor({ measures: ["a", "b"] })).toEqual([
      "kpi",
      "pie",
      "donut",
      "funnel",
      "table",
    ]);
    expect(chartTypesFor({ measures: ["revenue"], dimensions: ["region"] })).toEqual([
      "line",
      "area",
      "bar",
      "pie",
      "donut",
      "funnel",
      "pivot",
      "table",
    ]);
    expect(chartTypesFor({ measures: ["a", "b"], dimensions: ["region"], by: "month" })).toContain(
      "heatmap",
    );
    expect(chartTypesFor({ measures: ["a", "b"], by: "month" })).toContain("combo");
  });

  it("gives a chart drawn as another type its axis and split from the query", () => {
    expect(
      chartAsType(
        { type: "table" },
        { measures: ["revenue"], dimensions: ["region", "plan"] },
        "heatmap",
      ),
    ).toEqual({ type: "heatmap", x: "region", series: "plan", y: ["revenue"] });
  });
});

describe("several measures split by a field", () => {
  it("draws one series per value and measure", () => {
    const rows = [
      { region: "EU", plan: "pro", revenue: 10, orders: 2 },
      { region: "EU", plan: "free", revenue: 4, orders: 5 },
      { region: "US", plan: "pro", revenue: 7, orders: 1 },
    ];
    const { series, points } = chartData(
      {
        type: "bar",
        x: "region",
        series: "plan",
        y: ["revenue", "orders"],
        labels: { orders: "Orders" },
      },
      rows,
      { time: false },
    );
    expect(series.map((entry) => entry.name)).toEqual([
      "pro · revenue",
      "free · revenue",
      "pro · Orders",
      "free · Orders",
    ]);
    expect(points.find((point) => point.x === "EU")).toMatchObject({
      s0_0: 10,
      s1_0: 4,
      s0_1: 2,
      s1_1: 5,
    });
  });

  it("orders and caps categories as the chart says", () => {
    const rows = ["b", "a", "c"].map((name, index) => ({ name, value: index + 1 }));
    const spec: ChartSpec = {
      type: "bar",
      x: "name",
      y: ["value"],
      display: { order: "label", topN: 2 },
    };
    const { points, hidden } = chartData(spec, rows, { time: false });
    expect(points.map((point) => point.x)).toEqual(["a", "b"]);
    expect(hidden).toBe(1);
  });
});

describe("tables", () => {
  const rows = [
    { region: "EU", revenue: 10, avg: 3 },
    { region: "US", revenue: 30, avg: 5 },
    { region: "APAC", revenue: 20, avg: null },
  ];

  it("sort numbers as numbers, with gaps last", () => {
    expect(
      sortRows(rows, { field: "revenue", direction: "desc" }).map((row) => row.region),
    ).toEqual(["US", "APAC", "EU"]);
    expect(sortRows(rows, { field: "avg", direction: "asc" }).map((row) => row.region)).toEqual([
      "EU",
      "US",
      "APAC",
    ]);
  });

  it("total only the measures that add up", () => {
    expect(
      columnTotals(rows, ["region", "revenue", "avg"], { type: "table", additive: ["revenue"] }),
    ).toEqual({
      revenue: 60,
    });
  });

  it("show totals and sort by a header click", () => {
    render(
      <AnswerChart
        spec={{ type: "table", table: { totals: "bottom" }, additive: ["revenue"] }}
        rows={rows}
        title="Revenue"
      />,
    );
    expect(screen.getByText("Total")).toBeTruthy();
    expect(screen.getByText("60")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "revenue" }));
    const cells = screen.getAllByRole("cell").map((cell) => cell.textContent);
    expect(cells.slice(0, 3)).toEqual(["US", "30", "5"]);
  });

  it("pivot one field across another", () => {
    render(
      <AnswerChart
        spec={{
          type: "pivot",
          x: "region",
          series: "plan",
          y: ["revenue"],
          table: { totals: "bottom" },
        }}
        rows={[
          { region: "EU", plan: "pro", revenue: 10 },
          { region: "EU", plan: "free", revenue: 4 },
          { region: "US", plan: "pro", revenue: 7 },
        ]}
        title="Revenue"
      />,
    );
    expect(screen.getByRole("columnheader", { name: "free" })).toBeTruthy();
    // EU's total, and the grand total.
    expect(screen.getByRole("cell", { name: "14" })).toBeTruthy();
    expect(screen.getByRole("cell", { name: "21" })).toBeTruthy();
  });
});

describe("parts", () => {
  it("take the largest few slices and sum the rest", () => {
    const rows = Array.from({ length: 12 }, (_, index) => ({
      name: `n${index}`,
      value: index + 1,
    }));
    const parts = partsOf({ type: "pie", x: "name", y: ["value"] }, rows, undefined);
    expect(parts).toHaveLength(9);
    expect(parts.at(-1)).toMatchObject({ name: "Other", value: 1 + 2 + 3 + 4 });
  });

  it("are the measures themselves with nothing to group by", () => {
    expect(
      partsOf(
        { type: "funnel", y: ["visits", "signups"] },
        [{ visits: 100, signups: 20 }],
        undefined,
      ).map((part) => [part.name, part.value]),
    ).toEqual([
      ["visits", 100],
      ["signups", 20],
    ]);
  });

  it("draw a funnel with each step's conversion", () => {
    render(
      <AnswerChart
        spec={{ type: "funnel", y: ["visits", "signups"] }}
        rows={[{ visits: 100, signups: 20 }]}
        title="Funnel"
      />,
    );
    expect(screen.getByText("20%")).toBeTruthy();
  });
});

describe("exports", () => {
  it("write CSV with labels, quoting and formula guards", () => {
    expect(
      rowsToCsv(
        [
          { name: 'a "b", c', value: 1 },
          { name: "=SUM(A1)", value: -2 },
        ],
        { name: "Name" },
      ),
    ).toBe('Name,value\r\n"a ""b"", c",1\r\n\'=SUM(A1),-2');
  });

  it("zip a workbook a spreadsheet can open", () => {
    const bytes = rowsToXlsx([{ region: "EU", revenue: 10 }]);
    // A local file header, and the end of the central directory.
    expect([...bytes.slice(0, 4)]).toEqual([0x50, 0x4b, 0x03, 0x04]);
    expect([...bytes.slice(-22, -18)]).toEqual([0x50, 0x4b, 0x05, 0x06]);
    expect(new TextDecoder().decode(bytes)).toContain("<v>10</v>");
    expect(zipStored([{ name: "a.txt", data: "hi" }]).length).toBe(30 + 5 + 2 + 46 + 5 + 22);
  });
});

describe("the registry", () => {
  it("gives every chart type a view and an icon", async () => {
    const { CHART_VIEWS } = await import("./registry");
    const { CHART_TYPES } = await import("../../charts");
    for (const type of CHART_TYPES) {
      expect(CHART_VIEWS[type].View).toBeTypeOf("function");
      expect(CHART_VIEWS[type].icon).toBeTruthy();
    }
  });
});

describe("sorting a table by its headers", () => {
  it("cycles text A–Z, Z–A, then the order the query returned", () => {
    const rows = [{ currency: "GBP" }, { currency: "EUR" }, { currency: "USD" }];
    render(<AnswerChart spec={{ type: "table" }} rows={rows} title="Currencies" />);
    const header = screen.getByRole("button", { name: "currency" });
    const order = () => screen.getAllByRole("cell").map((cell) => cell.textContent);
    fireEvent.click(header);
    expect(order()).toEqual(["EUR", "GBP", "USD"]);
    fireEvent.click(header);
    expect(order()).toEqual(["USD", "GBP", "EUR"]);
    fireEvent.click(header);
    expect(order()).toEqual(["GBP", "EUR", "USD"]);
  });
});

describe("tables paged by the host", () => {
  const spec: ChartSpec = {
    type: "table",
    additive: ["revenue"],
    table: { totals: "bottom", pageSize: 10 },
  };
  const page = Array.from({ length: 10 }, (_, index) => ({
    customer: `c${index + 10}`,
    revenue: 100 - index,
  }));

  it("shows the host's page as given, its totals, and asks for the next page and sort", () => {
    const calls: unknown[] = [];
    render(
      <AnswerChart
        spec={spec}
        rows={page}
        title="Customers"
        paging={{
          offset: 10,
          size: 10,
          hasMore: true,
          onPage: (offset) => calls.push(["page", offset]),
          onSort: (sort) => calls.push(["sort", sort]),
          totals: { revenue: 123456 },
        }}
      />,
    );
    // The total covers every row, not the page's 955.
    expect(screen.getByText("123,456")).toBeTruthy();
    expect(screen.getByText("11–20")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Next page" }));
    fireEvent.click(screen.getByRole("button", { name: "Previous page" }));
    fireEvent.click(screen.getByRole("button", { name: "revenue" }));
    expect(calls).toEqual([
      ["page", 20],
      ["page", 0],
      ["sort", { field: "revenue", direction: "desc" }],
    ]);
    // The rows stay in the host's order: nothing is sorted here.
    const cells = screen.getAllByRole("row").slice(1, 3);
    expect(cells[0]!.textContent).toContain("c10");
  });

  it("has no next page on the last one", () => {
    render(
      <AnswerChart
        spec={spec}
        rows={page.slice(0, 4)}
        title="Customers"
        paging={{ offset: 20, size: 10, hasMore: false, onPage: () => {}, onSort: () => {} }}
      />,
    );
    expect(screen.getByText("21–24")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Next page" }).hasAttribute("disabled")).toBe(true);
  });

  it("puts a pivot's host totals and Other column in place", () => {
    const pivot: ChartSpec = {
      type: "pivot",
      x: "region",
      series: "plan",
      y: ["avg"],
      table: { totals: "bottom" },
    };
    render(
      <AnswerChart
        spec={pivot}
        rows={[
          { region: "EMEA", plan: "Other", avg: 5 },
          { region: "EMEA", plan: "team", avg: 3 },
        ]}
        title="Plans"
        paging={{
          offset: 0,
          size: 25,
          hasMore: false,
          onPage: () => {},
          onSort: () => {},
          pivotTotals: {
            rows: [{ region: "EMEA", avg: 4.2 }],
            columns: [
              { plan: "team", avg: 3 },
              { plan: "Other", avg: 5 },
            ],
            grand: { avg: 4.2 },
          },
        }}
      />,
    );
    const heads = screen.getAllByRole("columnheader").map((cell) => cell.textContent);
    expect(heads.slice(1)).toEqual(["team", "Other", "Total"]);
    // An average's totals are the host's exact ones, not sums of cells.
    expect(screen.getAllByText("4.2")).toHaveLength(2);
  });
});

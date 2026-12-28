import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import {
  CONTRACT_V2_FIXTURE,
  CONTRACT_V3_FIXTURE,
} from "@/lib/datasets/contract-versions.fixtures";
import { DataModelTable } from "./data-model-table";
import { DatasetDetail, datasetPageCounts } from "./dataset-detail";
import { dimensionRows, filterRows, measureRows, segmentRows } from "./model-table";

const v2 = CONTRACT_V2_FIXTURE.datasets[0]!;
const v3 = CONTRACT_V3_FIXTURE.datasets[0]!;

describe("Data Model rows on either contract version", () => {
  it("lists the filter allow-list on both versions", () => {
    // Contract 3 calls it `allowedFilters`; reading `filters` would show none.
    for (const dataset of [v2, v3]) {
      expect(filterRows(dataset).map((row) => [row.name, row.operators])).toEqual([
        ["status", "=, in"],
        ["createdAt", "≥, <, between"],
      ]);
      expect(datasetPageCounts(dataset).filters).toBe(2);
      expect(dimensionRows(dataset).find((row) => row.name === "status")?.filterName).toBe(
        "status",
      );
    }
  });

  it("labels window, shift and approximate measures with what they compute", () => {
    expect(
      measureRows(v3).map(({ name, type, kind, definition }) => [name, type, kind, definition]),
    ).toEqual([
      ["revenue", "Sum", "aggregate", "amount"],
      ["paidRevenue", "Sum", "aggregate", "amount"],
      ["customers", "Count distinct (approximate)", "aggregate", "customerId"],
      ["revenue7d", "Rolling 7 days", "window", "revenue over the trailing 7 days"],
      ["revenueRunningTotal", "Cumulative", "window", "revenue, running total"],
      ["revenueMtd", "Month to date", "window", "revenue, month to date"],
      ["revenuePriorYear", "Shifted 1 year back", "shift", "revenue, 1 year earlier"],
      [
        "customers30d",
        "Rolling 30 days (approximate)",
        "window",
        "customers over the trailing 30 days",
      ],
    ]);
    const rows = new Map(measureRows(v3).map((row) => [row.name, row]));
    expect(rows.get("paidRevenue")?.filters).toEqual(["status = 'paid'"]);
    expect(rows.get("revenue7d")?.note).toMatch(/time grain and a bounded time range/);
    expect(rows.get("customers")?.note).toMatch(/^Approximate/);
    expect(rows.get("customers30d")?.note).toMatch(/time range.*Approximate/);
  });

  it("keeps contract 2 measures as they were", () => {
    expect(measureRows(v2).map(({ type, kind, approximate }) => [type, kind, approximate])).toEqual(
      [
        ["Sum", "aggregate", false],
        ["Count distinct", "aggregate", false],
      ],
    );
  });

  it("lists segments on contract 3 and none on contract 2", () => {
    expect(segmentRows(v3)).toEqual([
      {
        name: "enterprise",
        label: "Enterprise",
        condition: "tier = 'enterprise'",
        description: "Orders from enterprise-tier customers.",
      },
    ]);
    expect(segmentRows(v2)).toEqual([]);
  });

  it("marks the alternate time key among the dimensions", () => {
    const flags = (dataset: typeof v2 | typeof v3) =>
      dimensionRows(dataset)
        .filter((row) => row.isTimeField || row.isAlternateTimeField)
        .map((row) => [row.name, row.isTimeField, row.isAlternateTimeField]);
    expect(flags(v3)).toEqual([
      ["createdAt", true, false],
      ["shippedAt", false, true],
    ]);
    expect(flags(v2)).toEqual([["createdAt", true, false]]);
  });
});

describe("DataModelTable on contract 3", () => {
  const render = (dataset: typeof v2 | typeof v3, tab: "filters" | "measures") =>
    renderToStaticMarkup(
      <DataModelTable
        datasets={[dataset]}
        page={{ view: "dataset", dataset: "orders", tab }}
        versionLabel="Production 1a2b3c4d"
        codeManaged={false}
      />,
    );

  it("shows segments under the filters, and only when there are some", () => {
    const html = render(v3, "filters");
    expect(html).toContain("Segments");
    expect(html).toContain("tier = &#x27;enterprise&#x27;");
    expect(html).toContain("Orders from enterprise-tier customers.");
    expect(render(v2, "filters")).not.toContain("Segments");
  });

  it("labels each measure's kind in the table", () => {
    const html = render(v3, "measures");
    expect(html).toContain("rolling 7 days");
    expect(html).toContain("shifted 1 year back");
    expect(html).toContain("count distinct (approximate)");
  });

  it("shows the time keys and event declaration under the dataset title", () => {
    const html = (dataset: typeof v2 | typeof v3) =>
      renderToStaticMarkup(<DatasetDetail dataset={dataset} tab="measures" />);
    expect(html(v2)).toContain("Time: createdAt · Event dataset: customerId / status");
    expect(html(v3)).toContain(
      "Time: createdAt (also shippedAt) · Event dataset: customerId / status",
    );
  });
});

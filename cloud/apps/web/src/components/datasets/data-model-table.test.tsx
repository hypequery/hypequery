import type { ProtocolDeploymentDataset } from "@hypequery/protocol";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { orders } from "@/components/datasets/model-table.fixtures";
import { DataModelTable } from "./data-model-table";

const customers = {
  name: "customers",
  source: "customers",
  tenant: { kind: "not-required" },
  dimensions: [],
  measures: [],
  filters: [],
  relationships: [],
} as unknown as ProtocolDeploymentDataset;

const render = (props: Partial<Parameters<typeof DataModelTable>[0]> = {}) =>
  renderToStaticMarkup(
    <DataModelTable
      datasets={[orders, customers]}
      versionLabel="Production 1a2b3c4d"
      codeManaged={false}
      {...props}
    />,
  );

describe("DataModelTable", () => {
  it("badges a dataset whose source is in another database, and only that one", () => {
    const accounts = {
      ...customers,
      name: "accounts",
      source: "crm.accounts",
    } as unknown as ProtocolDeploymentDataset;
    const html = render({
      datasets: [accounts, orders],
      page: { view: "dataset", dataset: "accounts", tab: "measures" },
    });
    // On the dataset's page, and on its row in the sidebar's dataset list.
    expect(html.match(/data-slot="database-badge"/g)).toHaveLength(2);
    expect(html).toContain("Reads crm.accounts from the crm database");
    expect(render()).not.toContain('data-slot="database-badge"');
  });

  it("opens on the first dataset's measures, its section expanded in the sidebar tree", () => {
    const html = render();
    // No Back row: the dataset's section is open in place, under the model-wide pages.
    expect(html).not.toContain("Back to the data model");
    expect(html).toMatch(/aria-expanded="true"[^>]*><span[^>]*>orders</);
    expect(html).toMatch(/aria-expanded="false"[^>]*><span[^>]*>customers</);
    expect(html).toMatch(/<ul id="[^"]*" aria-label="orders"/);
    expect(html).toMatch(/aria-current="true"[^>]*><span[^>]*>Measures</);
    expect(html).toContain('<h2 id="');
    expect(html).toContain(">Measures</h2>");
    expect(html).not.toContain('role="tablist"');
    expect(html).toContain('data-slot="table"');
    expect(html).toContain("Revenue");
    expect(html).not.toContain("Inline editing coming soon");
    expect(html).not.toContain('aria-label="Edit revenue"');
    expect(html).not.toContain('aria-label="Delete revenue"');
    expect(html).not.toContain("Add measure");
    expect(html).toContain("revenue / nullIfZero(paidOrders)");
    expect(html).toContain("where status = &#x27;paid&#x27;");
  });

  it("lists every page of the dataset with counts, and shows only the open one", () => {
    const html = render();
    for (const page of ["Measures", "Dimensions", "Custom filters", "Relationships"]) {
      expect(html).toContain(page);
    }
    for (const count of [6, 3, 1]) {
      expect(html).toContain(`<span class="shrink-0 text-text-dim">${count}</span>`);
    }
    expect(html).not.toContain("Access &amp; limits");
  });

  it("keeps Production free of the locked notice and duplicate New draft action", () => {
    const html = render();
    expect(html).not.toContain("is locked");
    expect(html).not.toContain("New draft");
    expect(html).not.toContain('role="note"');
  });

  it("points code-managed models at hypequery deploy", () => {
    const html = render({ codeManaged: true });
    expect(html).toContain("is managed by code");
    expect(html).toContain("hypequery deploy");
  });

  it("says when a version has no datasets", () => {
    expect(render({ datasets: [] })).toContain("This version has no datasets.");
  });
  it("keeps fields beyond the previous 50-row page available with stable identities", () => {
    const manyMeasures = Array.from({ length: 60 }, (_, index) => ({
      ...orders.measures[0]!,
      name: `measure_${index}` as (typeof orders.measures)[number]["name"],
    }));
    const html = render({ datasets: [{ ...orders, measures: manyMeasures }] });
    expect(html).toContain('data-row-id="measure_59"');
    expect(html).toContain('aria-label="Data Model scroll area"');
    expect(html).not.toContain('aria-label="measures scroll area"');
    expect(html).not.toContain("Page 1 of");
  });
});

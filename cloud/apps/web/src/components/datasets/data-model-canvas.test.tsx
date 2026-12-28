import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { orders } from "@/components/datasets/model-table.fixtures";
import type { ProtocolDeploymentDataset } from "@hypequery/protocol";
import { DataModelCanvas } from "./data-model-canvas";
import { DataModelTable } from "./data-model-table";

const customers = {
  name: "customers",
  source: "customers",
  tenant: { kind: "not-required" },
  dimensions: [],
  measures: [],
  filters: [],
  relationships: [
    {
      name: "orders",
      kind: "hasMany",
      target: "orders",
      from: "id",
      to: "customerId",
      queryable: false,
    },
  ],
} as unknown as ProtocolDeploymentDataset;

const render = (datasets: readonly ProtocolDeploymentDataset[]) =>
  renderToStaticMarkup(<DataModelCanvas datasets={datasets} onSelect={() => {}} />);

describe("DataModelCanvas", () => {
  it("draws every dataset as a focusable box with its source and counts", () => {
    const html = render([orders, customers]);
    expect(html).toContain("2 datasets and 1 relationship");
    expect(html).toContain('aria-label="Orders: 6 measures, 3 dimensions. Select dataset."');
    expect(html).toContain('tabindex="0"');
    expect(html).toContain(">orders</text>");
    expect(html).toContain("createdAt");
    expect(html).toContain('data-field="customerId"');
    expect(html).toContain('data-field="revenue"');
  });

  it("labels each join with its cardinality and columns", () => {
    const html = render([orders, customers]);
    expect(html).toContain("many → one");
    expect(html).toContain("customer, orders: orders.customerId = customers.id (many to one)");
  });

  it("shows a database pill only on a dataset whose source is in another database", () => {
    const accounts = {
      ...customers,
      name: "accounts",
      source: "crm.accounts",
    } as unknown as ProtocolDeploymentDataset;
    const html = render([orders, accounts]);
    expect(html).toContain('data-database="crm"');
    expect(html).toContain("Reads crm.accounts from the crm database");
    expect(html).toContain(">accounts</text>");
    expect(html.match(/data-database=/g)).toHaveLength(1);
    expect(render([orders, customers])).not.toContain("data-database=");
  });

  it("offers zoom controls", () => {
    const html = render([orders, customers]);
    for (const label of ["Zoom out", "Reset zoom", "Zoom in"]) expect(html).toContain(label);
  });

  it("says when a version has no datasets", () => {
    expect(render([])).toContain("This version has no datasets.");
  });
});

describe("DataModelTable view content", () => {
  it("shows a dataset's page until the Diagram replaces it", () => {
    const props = {
      datasets: [orders, customers],
      versionLabel: "Production 1a2b3c4d",
      codeManaged: false,
      views: [{ view: "diagram" as const }],
    };
    expect(renderToStaticMarkup(<DataModelTable {...props} />)).toContain('data-slot="table"');

    const html = renderToStaticMarkup(
      <DataModelTable
        {...props}
        page={{ view: "diagram" }}
        viewContent={<DataModelCanvas datasets={props.datasets} onSelect={() => {}} />}
      />,
    );
    expect(html).toContain("2 datasets and 1 relationship");
    expect(html).not.toContain('data-slot="table"');
    expect(html).not.toContain('role="tablist"');
    // The Diagram is a top-level page; every dataset's section is closed.
    expect(html).toMatch(/aria-current="true"[^>]*><span[^>]*>Diagram</);
    expect(html).not.toContain('aria-expanded="true"');
    expect(html).not.toContain(">Canvas<");
    expect(html).toContain(">Datasets</p>");
  });
});

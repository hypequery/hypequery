import { useTable } from "@tanstack/react-table";
import { dataTableFeatures } from "./data-table-features";
import type { DataTableColumnDef as ColumnDef } from "@/components/ui/data-table-features";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { DataTable, DataTableView } from "./data-table";

type Row = { name: string };
const columns: ColumnDef<Row>[] = [{ header: "Name", cell: ({ row }) => row.original.name }];

function FieldTableHarness({
  data,
  filter = "",
  sort = false,
}: {
  data: Row[];
  filter?: string;
  sort?: boolean;
}) {
  const table = useTable({
    features: dataTableFeatures,
    columns: [{ accessorKey: "name", header: "Name" }],
    data,
    manualPagination: true,
    state: { globalFilter: filter, sorting: sort ? [{ id: "name", desc: true }] : [] },
    globalFilterFn: "includesString",
  });
  return <DataTableView table={table} emptyMessage="No matches." />;
}

describe("DataTable", () => {
  it("renders rows through the shadcn table primitives", () => {
    const html = renderToStaticMarkup(
      <DataTable columns={columns} data={[{ name: "revenue" }]} emptyMessage="None." />,
    );
    expect(html).toContain('data-slot="table"');
    expect(html).toContain('data-slot="table-head"');
    expect(html).toContain(">revenue</td>");
    expect(html).not.toContain("None.");
  });

  it("shows the empty message across every column", () => {
    const html = renderToStaticMarkup(
      <DataTable columns={columns} data={[]} emptyMessage="None." />,
    );
    expect(html).toContain('colSpan="1"');
    expect(html).toContain("None.");
  });

  it("paginates past the page size", () => {
    const data = Array.from({ length: 3 }, (_, i) => ({ name: `m${i}` }));
    const html = renderToStaticMarkup(
      <DataTable columns={columns} data={data} emptyMessage="None." pageSize={2} />,
    );
    expect(html).toContain("1–2 of 3");
    expect(html).toContain('aria-label="Next page"');
    expect(html).not.toContain(">m2</td>");
  });

  it("shows one server page with its own pager", () => {
    const data = Array.from({ length: 3 }, (_, i) => ({ name: `m${i}` }));
    const html = renderToStaticMarkup(
      <DataTable
        columns={columns}
        data={data}
        emptyMessage="None."
        pageSize={2}
        pagination={{
          label: "3 on this page",
          hasPrevious: false,
          hasNext: true,
          onPageChange: () => {},
        }}
      />,
    );
    expect(html).toContain(">m2</td>");
    expect(html).toContain("3 on this page");
    expect(html).toMatch(/<button(?=[^>]*aria-label="Previous page")(?=[^>]*disabled)/);
  });

  it("shows skeleton rows under the real header while loading", () => {
    const html = renderToStaticMarkup(
      <DataTable columns={columns} data={[]} emptyMessage="None." loading />,
    );
    expect(html).toContain(">Name</th>");
    expect(html).toContain('data-slot="table-skeleton-row"');
    expect(html).not.toContain("None.");
  });

  it("renders a row-header column as th scope=row with a per-row class", () => {
    const html = renderToStaticMarkup(
      <DataTable
        columns={[
          {
            id: "name",
            header: "Name",
            cell: ({ row }) => row.original.name,
            meta: { rowHeader: true, cellClassName: (row: Row) => `tone-${row.name}` },
          },
        ]}
        data={[{ name: "a" }]}
        emptyMessage="None."
      />,
    );
    expect(html).toMatch(/<th(?=[^>]*scope="row")(?=[^>]*tone-a)[^>]*>a<\/th>/);
  });
  it("keeps field tables unpaginated when they contain more than ten rows", () => {
    const data = Array.from({ length: 13 }, (_, i) => ({ name: `field-${i}` }));
    const html = renderToStaticMarkup(<FieldTableHarness data={data} />);
    expect(html).toContain(">field-12</td>");
    expect(html).not.toContain("Page 1 of");
  });

  it("filters and sorts fields with the registered v9 row models", () => {
    const html = renderToStaticMarkup(
      <FieldTableHarness
        data={[{ name: "alpha" }, { name: "beta" }, { name: "alpha-zeta" }]}
        filter="alpha"
        sort
      />,
    );
    expect(html).not.toContain(">beta</td>");
    expect(html.indexOf(">alpha-zeta</td>")).toBeLessThan(html.indexOf(">alpha</td>"));
    const empty = renderToStaticMarkup(
      <FieldTableHarness data={[{ name: "beta" }]} filter="missing" />,
    );
    expect(empty).toContain("No matches.");
  });
});

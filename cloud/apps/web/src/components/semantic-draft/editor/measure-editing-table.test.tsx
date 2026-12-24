import type { ProtocolDeploymentMeasure } from "@hypequery/protocol";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { MeasureEditingTable } from "./measure-editing-table";
import type { MeasureEdit } from "@/lib/semantic-draft/contract/measure-input";
const edit: MeasureEdit = {
  originalName: "revenue",
  name: "revenue",
  type: "sum",
  field: "amount",
  formula: "",
  label: "Revenue",
  description: "Total sales",
  format: "currency",
  currency: "EUR",
};
const props = {
  datasetIndex: 0,
  edits: [edit],
  baseline: [edit],
  columnNames: ["amount"],
  disabled: false,
  checking: false,
  valid: true,
  references: [{ columns: ["amount"], measures: [] }],
  onEdit: () => {},
  onChange: () => {},
  onApply: () => {},
  onCancel: () => {},
  onAdd: () => {},
  onRemove: () => {},
};
describe("editable measure table", () => {
  it("keeps summary rows compact until Edit is selected", () => {
    const html = renderToStaticMarkup(<MeasureEditingTable {...props} editor={null} />);
    expect(html).toContain('aria-label="Editable measures"');
    // Edit and Delete sit in the row's options menu.
    expect(html).toContain('aria-label="Options for revenue"');
    expect(html).toContain('aria-label="Filter measures"');
    expect(html).toContain("sum(amount)");
    expect(html).not.toContain('aria-label="Measure name"');
  });
  it("shows saved fixed filters and reads merges as what they count", () => {
    const outstanding = { ...edit, originalName: "outstanding", name: "outstanding" };
    const users = { ...edit, originalName: "users", name: "users", type: "merge", field: "users" };
    const stored = [
      {
        name: "outstanding",
        aggregation: "sum",
        field: "amount",
        filters: [
          {
            kind: "comparison",
            operator: "eq",
            left: { kind: "reference", name: "status" },
            right: { kind: "literal", value: "open" },
          },
        ],
      },
      { name: "users", aggregation: "merge", stateFunction: "uniq", field: "users", filters: [] },
    ] as unknown as ProtocolDeploymentMeasure[];
    const html = renderToStaticMarkup(
      <MeasureEditingTable
        {...props}
        edits={[edit, outstanding, users]}
        baseline={[edit, outstanding, users]}
        stored={stored}
        editor={null}
      />,
    );
    expect(html).toContain("where status = &#x27;open&#x27;");
    expect(html.match(/where /g)).toHaveLength(1);
    expect(html).toContain("Unique count (merged)");
    expect(html).toContain("uniqMerge(users)");
    expect(html).toContain("Combines stored states, so a longer period counts each value once.");
  });
  it("expands one row with Apply/Cancel and validated references", () => {
    const html = renderToStaticMarkup(
      <MeasureEditingTable {...props} editor={{ index: 0, value: edit }} />,
    );
    expect(html).toContain('aria-label="Measure name"');
    expect(html).toContain('aria-label="Measure type"');
    expect(html).toContain('aria-label="Measure currency"');
    expect(html).toContain("uses amount");
    expect(html).toContain("Apply");
    expect(html).toContain("Cancel");
  });
});

import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { MeasureCheckResults } from "./measure-check-results";
import type { MeasureCheck } from "@hypequery/onboard-engine/measure-checks";
const check: MeasureCheck = {
  check: "J1",
  dataset: "orders",
  measure: "revenue",
  relationship: "customer",
  applicable: true,
  outcome: "failed",
  reason: "The join multiplies rows.",
  fingerprint: "private",
  difference: "0",
  impactPercent: 0,
  rowDifference: "3",
  rowImpactPercent: 100,
  proof: {
    sql: "SELECT proof_only",
    result: { primary_rows: "3", secondary_rows: "6" },
    at: "2026-10-24T00:00:00Z",
  },
};
describe("measure verification proof cards", () => {
  it("shows computed measure and row impact with plain status and customer-only expandable proof", () => {
    const html = renderToStaticMarkup(<MeasureCheckResults checks={[check]} />);
    expect(html).toContain("Join impact");
    expect(html).toContain("Needs review");
    expect(html).toContain("Measure difference: 0");
    expect(html).toContain("Row difference: 3");
    expect(html).toContain("100%");
    expect(html).toContain("Show query and result proof");
    // Laid out and coloured as SQL, so compare the text without markup or line breaks.
    expect(html.replace(/<[^>]+>/g, "").replace(/\s+/g, " ")).toContain("SELECT proof_only");
    expect(html).toContain("Checked over all matching rows");
  });
  it("distinguishes unavailable checks from nonapplicable relationships", () => {
    const html = renderToStaticMarkup(
      <MeasureCheckResults
        checks={[
          { ...check, outcome: "skipped", proof: null },
          { ...check, applicable: false, outcome: "skipped", proof: null },
        ]}
      />,
    );
    expect(html).toContain("Not verified");
    expect(html).toContain("Not applicable");
    expect(html).not.toContain("Show query and result proof");
  });
});

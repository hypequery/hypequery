import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { DraftUpdateConflict } from "./draft-update-review";
import type { DraftMergeConflict } from "@/lib/semantic-draft/review/merge";
const conflict: DraftMergeConflict = {
  id: '["datasets","orders"]',
  path: ["datasets", "orders"],
  base: { present: true, value: null },
  draft: { present: false },
  published: { present: true, value: null },
};
describe("draft conflict choices", () => {
  it("shows removal separately from null and requires a choice rather than preselecting a side", () => {
    const html = renderToStaticMarkup(
      <DraftUpdateConflict conflict={conflict} disabled={false} onChoice={() => {}} />,
    );
    expect(html).toContain("Removed");
    expect(html).toContain("Not set");
    expect(html).toContain("Remove from draft");
    expect(html).toContain("Use Production");
    expect(html).not.toContain('checked=""');
  });
  it("shows the selected Production value and locks choices while a request is in flight", () => {
    const html = renderToStaticMarkup(
      <DraftUpdateConflict conflict={conflict} choice="published" disabled onChoice={() => {}} />,
    );
    expect(html.match(/checked=""/g)).toHaveLength(1);
    expect(html.match(/disabled=""/g)).toHaveLength(2);
  });
});

it("shows measure properties and edit/removal colors without JSON or internal paths", () => {
  const measure = {
    name: "luke_test_measure",
    aggregation: "count",
    field: "trip_id",
    filters: [],
    description: "Count of trips",
    format: "number",
  };
  const html = renderToStaticMarkup(
    <DraftUpdateConflict
      conflict={{
        id: "measure",
        path: ["datasets", "trips", "measures", measure.name],
        base: { present: true, value: measure },
        draft: { present: true, value: { ...measure, description: "Luke's awesome description" } },
        published: { present: false },
      }}
      disabled={false}
      onChoice={() => {}}
    />,
  );
  expect(html).toContain("trips.luke_test_measure");
  expect(html).toContain("Source column");
  expect(html).toContain("Count");
  expect(html).toContain("None");
  expect(html).toContain("Accept removal");
  expect(html).toContain("bg-amber-500/10");
  expect(html).toContain("bg-destructive/10");
  expect(html).not.toContain("Original values");
  expect(html).not.toContain("<details");
  expect(html).not.toContain("<pre");
  expect(html).not.toContain("datasets →");
  expect(html).not.toContain("&quot;aggregation&quot;");
});

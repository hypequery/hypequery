import { describe, expect, it } from "vitest";
import { orders } from "@/components/datasets/model-table.fixtures";
import { businessProfileSchema, glossaryEntries } from "./documents";

describe("rendered glossary", () => {
  it("matches KPI terms and synonyms case-insensitively, retaining undefined business terms", () => {
    const datasets = [
      {
        ...orders,
        measures: orders.measures.map((measure) =>
          measure.name === "revenue" ? { ...measure, synonyms: ["MRR"] } : measure,
        ),
      },
    ];
    const entries = glossaryEntries(
      {
        kpis: [{ name: "mrr", definition: "Monthly recurring revenue" }],
        glossary: [{ term: "Activation", meaning: "First successful query" }],
      },
      datasets,
    );
    expect(entries.find((entry) => entry.term === "mrr")).toMatchObject({
      undefined: false,
      fields: [{ dataset: "orders", name: "revenue", kind: "measure" }],
    });
    expect(entries.find((entry) => entry.term === "Activation")).toMatchObject({ undefined: true });
    expect(entries.find((entry) => entry.term === "Status")).toMatchObject({ undefined: false });
  });
  it("lists each field once, under its label, with its name and synonyms as other names", () => {
    const measure = orders.measures[0]!;
    const datasets = [
      {
        ...orders,
        measures: [
          { ...measure, label: "Open invoices", name: "open_invoices", synonyms: ["unpaid"] },
        ],
        dimensions: [],
      },
    ];
    const entries = glossaryEntries({}, datasets as never);
    expect(entries.map((entry) => entry.term)).toEqual(["Open invoices"]);
    expect(entries[0]).toMatchObject({
      alsoCalled: ["open_invoices", "unpaid"],
      fields: [{ dataset: "orders", name: "open_invoices", kind: "measure" }],
    });
  });
  it("marks a KPI undefined until a measure implements it", () => {
    const entries = glossaryEntries({ kpis: [{ name: "Status", definition: "Order state" }] }, [
      orders,
    ]);
    expect(entries.find((entry) => entry.term === "Status")).toMatchObject({ undefined: true });
  });
  it("names where each definition is written and ignores case, spacing and a closing full stop", () => {
    const conflicting = glossaryEntries(
      { glossary: [{ term: "Revenue", meaning: "Net revenue" }] },
      [orders],
    ).find((entry) => entry.term === "Revenue");
    expect(conflicting?.definitions).toEqual([
      { text: "Net revenue", sources: [{ from: "glossary" }] },
      {
        text: "Total paid order value.",
        sources: [{ from: "field", dataset: "orders", name: "revenue", kind: "measure" }],
      },
    ]);
    const reworded = glossaryEntries(
      { glossary: [{ term: "Revenue", meaning: "total  paid order value" }] },
      [orders],
    ).find((entry) => entry.term === "Revenue");
    expect(reworded).toMatchObject({ ambiguous: false, meanings: ["total  paid order value"] });
    expect(reworded?.definitions[0]?.sources).toHaveLength(2);
  });
  it("flags conflicting definitions and follows model changes without persisted documents", () => {
    const profile = { glossary: [{ term: "Revenue", meaning: "Net revenue" }] };
    expect(
      glossaryEntries(profile, [orders]).find((entry) => entry.term === "Revenue")?.ambiguous,
    ).toBe(true);
    expect(glossaryEntries(profile, []).find((entry) => entry.term === "Revenue")).toMatchObject({
      ambiguous: false,
      undefined: true,
    });
  });
});
it("validates the complete editable profile and bounds untrusted input", () => {
  expect(
    businessProfileSchema.safeParse({
      summary: "Company",
      businessModel: "SaaS",
      goals: ["Growth"],
      kpis: [{ name: "MRR", definition: "Recurring revenue" }],
      glossary: [{ term: "User", meaning: "Account" }],
      caveats: [],
    }).success,
  ).toBe(true);
  for (const invalid of [
    { summary: "x".repeat(4001) },
    { contract: {} },
    { kpis: [{ name: "", definition: "" }] },
    { glossary: Array.from({ length: 101 }, () => ({ term: "x", meaning: "x" })) },
  ])
    expect(businessProfileSchema.safeParse(invalid).success).toBe(false);
});

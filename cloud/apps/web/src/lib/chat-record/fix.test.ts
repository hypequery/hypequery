import type { ProtocolDeploymentContract, ProtocolDeploymentContractV3 } from "@hypequery/protocol";
import { describe, expect, it } from "vitest";

import {
  contractWithFix,
  diagnosisSchema,
  fixDiff,
  headline,
  profileWithFix,
  queryWithFix,
  type Fix,
} from "./fix";

const contract = {
  datasets: [
    {
      name: "orders",
      dimensions: [{ name: "region", type: "string" }],
      measures: [
        { name: "gross_revenue", label: "Gross revenue", synonyms: ["revenue"] },
        { name: "net_revenue", label: "Net revenue" },
      ],
      filters: [],
    },
  ],
} as unknown as ProtocolDeploymentContract;

const glossary: Fix = {
  target: "glossary",
  term: "Revenue",
  meaning: "Order revenue after refunds.",
  field: "orders.net_revenue",
};

describe("fixes", () => {
  it("adds a glossary entry, or changes the meaning of one by term", () => {
    expect(profileWithFix({}, glossary)).toEqual({
      glossary: [
        { term: "Revenue", meaning: "Order revenue after refunds. Field: orders.net_revenue." },
      ],
    });
    const changed = profileWithFix(
      { glossary: [{ term: "revenue", meaning: "Gross." }] },
      glossary,
    );
    expect(changed?.glossary).toHaveLength(1);
    expect(changed?.glossary?.[0]?.meaning).toContain("after refunds");
    expect(profileWithFix({}, { target: "model", request: "Add net revenue." })).toBeNull();
  });

  it("adds a team preference to the business context's conventions, once", () => {
    const convention = { target: "convention", text: "Use fiscal quarters." } as const;
    const once = profileWithFix({ conventions: "Amounts in EUR." }, convention);
    expect(once?.conventions).toBe("Amounts in EUR.\nUse fiscal quarters.");
    expect(profileWithFix(once!, { ...convention, text: "use fiscal quarters." })).toBeNull();
    expect(fixDiff(convention)).toEqual({
      context: "conventions",
      lines: ["+ Use fiscal quarters."],
    });
  });

  it("puts a glossary term on the field it means, and field metadata on its field", () => {
    const fixed = contractWithFix(contract, glossary)!;
    const net = fixed.datasets[0]!.measures.find((measure) => measure.name === "net_revenue");
    expect(net?.synonyms).toEqual(["revenue"]);
    const metadata = contractWithFix(contract, {
      target: "field-metadata",
      dataset: "orders",
      field: "gross_revenue",
      synonyms: ["gross sales"],
      description: "Before refunds.",
    })!;
    expect(metadata.datasets[0]!.measures[0]).toMatchObject({
      synonyms: ["revenue", "gross sales"],
      description: "Before refunds.",
    });
    expect(contractWithFix(contract, { target: "none" })).toBeNull();
    expect(
      contractWithFix(contract, { target: "field-metadata", dataset: "orders", field: "missing" }),
    ).toBeNull();
  });

  it("changes filter metadata through each contract version's allow-list", () => {
    const fix: Fix = {
      target: "field-metadata",
      dataset: "orders",
      field: "status",
      label: "Order status",
      synonyms: ["state"],
    };
    const v2 = contractWithFix(
      {
        ...contract,
        datasets: [{ ...contract.datasets[0]!, filters: [{ name: "status", type: "string" }] }],
      } as unknown as ProtocolDeploymentContract,
      fix,
    );
    const v2Filter = (v2?.datasets[0] as unknown as { filters: readonly unknown[] }).filters[0];
    expect(v2Filter).toMatchObject({
      name: "status",
      label: "Order status",
      synonyms: ["state"],
    });

    const v3 = {
      kind: "hypequery-deployment",
      version: 3,
      datasets: [
        {
          name: "orders",
          dimensions: [],
          measures: [],
          allowedFilters: [{ name: "status", type: "string" }],
        },
      ],
    } as unknown as ProtocolDeploymentContractV3;
    const fixedV3 = contractWithFix(v3, fix);
    expect(fixedV3?.datasets[0]?.allowedFilters[0]).toMatchObject({
      name: "status",
      label: "Order status",
      synonyms: ["state"],
    });
  });

  it("swaps the flagged field for the fix's in the answer's query", () => {
    const query = {
      measures: ["gross_revenue"],
      dimensions: ["region"],
      orderBy: [{ field: "gross_revenue", direction: "desc" as const }],
    };
    expect(queryWithFix(query, "orders", "measure:gross_revenue", glossary)).toEqual({
      measures: ["net_revenue"],
      dimensions: ["region"],
      orderBy: [{ field: "net_revenue", direction: "desc" }],
    });
    // Another dataset, no part, or a fix with no field: nothing to re-run.
    expect(queryWithFix(query, "customers", "measure:gross_revenue", glossary)).toBeNull();
    expect(queryWithFix(query, "orders", undefined, glossary)).toBeNull();
    expect(queryWithFix(query, "orders", "measure:gross_revenue", { target: "none" })).toBeNull();
  });

  it("reads the headline number before and after", () => {
    expect(headline([{ region: "EU", net_revenue: 1_110_000 }], "net_revenue")).toBe(1_110_000);
    expect(headline([{ region: "EU", gross_revenue: "1240000" }], "gross_revenue")).toBe(1_240_000);
    expect(headline([], "net_revenue")).toBeNull();
  });

  it("validates a diagnosis: causes with evidence, a convention fix only by its text", () => {
    expect(
      diagnosisSchema.safeParse({
        causes: [
          {
            cause: "glossary-missing",
            evidence: "Revenue isn't in the glossary.",
            nodeId: "measure:gross_revenue",
            fix: glossary,
          },
        ],
      }).success,
    ).toBe(true);
    expect(diagnosisSchema.safeParse({ causes: [] }).success).toBe(false);
    expect(diagnosisSchema.safeParse({ causes: [{ cause: "guess", evidence: "x" }] }).success).toBe(
      false,
    );
    expect(fixDiff(glossary).lines).toEqual([
      "+ Revenue — Order revenue after refunds. Field: orders.net_revenue",
    ]);
  });
});

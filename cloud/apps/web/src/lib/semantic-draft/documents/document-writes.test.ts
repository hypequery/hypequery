import { describe, expect, it } from "vitest";
import type { ProtocolDeploymentContract } from "@hypequery/protocol";
import { glossaryChanged, profileDocuments } from "./document-writes";

const contract = (description: string) =>
  ({
    kind: "hypequery-deployment",
    version: 2,
    datasets: [
      {
        name: "orders",
        source: "orders",
        tenant: { kind: "not-required" },
        dimensions: [
          {
            name: "status",
            type: "string",
            source: { kind: "column", column: "status" },
            filterable: true,
            groupable: true,
            label: "Status",
            description,
          },
        ],
        measures: [],
        filters: [],
        relationships: [],
      },
    ],
  }) as unknown as ProtocolDeploymentContract;

describe("which documents a write touched", () => {
  it("splits a profile edit into business context and glossary terms", () => {
    expect(profileDocuments(undefined, { summary: "We sell shoes." })).toEqual(["business"]);
    expect(
      profileDocuments(
        { summary: "We sell shoes." },
        { summary: "We sell shoes.", glossary: [{ term: "Order", meaning: "A paid basket" }] },
      ),
    ).toEqual(["glossary"]);
    expect(profileDocuments({ summary: "a" }, { summary: "a" })).toEqual([]);
  });
  it("counts a field's copy as a glossary write, but not an unchanged model", () => {
    expect(glossaryChanged(contract("Where the order is."), contract("Order state."))).toBe(true);
    expect(glossaryChanged(contract("Same."), contract("Same."))).toBe(false);
  });
});

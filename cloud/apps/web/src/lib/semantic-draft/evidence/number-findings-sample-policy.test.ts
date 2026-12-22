import { describe, expect, it } from "vitest";
import type { ProtocolDeploymentContract } from "@hypequery/protocol";
import type { DiscoveredSchema, DiscoveredTable } from "@hypequery/onboard-engine/introspection";
import { withheldBy, type SamplePolicy } from "@hypequery/onboard-engine/sample-policy";
import { numberFindings } from "./number-findings";

// A currency code read from a column's samples is a sampled value. A
// provider (the assistant, or an agent on the connector) must not see it where
// the project's sample policy withholds that column.

const column = (name: string, type: string, stats?: { distinct: number; samples?: string[] }) => ({
  name,
  type,
  comment: "",
  supported: true,
  ...(stats ? { stats } : {}),
});
const table = (name: string, columns: unknown[]) =>
  ({ name, comment: "", supported: true, columns }) as unknown as DiscoveredTable;
const schema = (tables: DiscoveredTable[]) =>
  ({ database: "hq_saas", truncated: false, tables }) as unknown as DiscoveredSchema;
const contract = {
  kind: "hypequery-deployment",
  version: 2,
  datasets: [
    {
      name: "invoices",
      source: "invoices",
      tenant: { kind: "not-required" },
      dimensions: [],
      filters: [],
      relationships: [],
      measures: [{ name: "revenue", aggregation: "sum", field: "amount", filters: [] }],
    },
  ],
} as unknown as ProtocolDeploymentContract;

const invoices = table("invoices", [
  column("amount", "Decimal(18, 2)"),
  column("currency", "LowCardinality(String)", { distinct: 1, samples: ["CHF"] }),
]);
const rates = table("fx_rates", [
  column("rate", "Float64"),
  column("day", "Date"),
  column("from_currency", "String", { distinct: 2, samples: ["EUR", "USD"] }),
  column("to_currency", "String", { distinct: 1, samples: ["JPY"] }),
]);
const mixed = table("invoices", [
  column("amount", "Decimal(18, 2)"),
  column("currency", "LowCardinality(String)", { distinct: 2, samples: ["EUR", "USD"] }),
]);

const none: SamplePolicy = { mode: "none", overrides: [] };
const excluded = (table: string, column: string): SamplePolicy => ({
  mode: "all",
  overrides: [{ table, column, send: false }],
});

describe("number findings under the sample policy", () => {
  it("still names the code for members and where samples are sent", () => {
    const plain = numberFindings(schema([invoices]), contract);
    expect(JSON.stringify(plain)).toContain("CHF");
    const sent = numberFindings(
      schema([invoices]),
      contract,
      {},
      [],
      withheldBy(schema([invoices]), { mode: "all", overrides: [] }),
    );
    expect(JSON.stringify(sent)).toContain("CHF");
  });

  it("never names a currency code read from a withheld column", () => {
    for (const policy of [none, excluded("invoices", "currency")]) {
      const findings = numberFindings(
        schema([invoices]),
        contract,
        {},
        [],
        withheldBy(schema([invoices]), policy),
      );
      expect(JSON.stringify(findings)).not.toContain("CHF");
    }
  });

  it("keeps the rates table's target currency out when its column is withheld", () => {
    const discovered = schema([mixed, rates]);
    const sent = numberFindings(discovered, contract);
    expect(JSON.stringify(sent)).toContain("JPY");
    const withheld = numberFindings(
      discovered,
      contract,
      {},
      [],
      withheldBy(discovered, excluded("fx_rates", "to_currency")),
    );
    const text = JSON.stringify(withheld);
    expect(text).not.toContain("JPY");
    // The finding itself survives: a count of currencies is not a sampled value.
    expect(withheld.map((finding) => finding.kind)).toEqual(["mixed-units"]);
    expect(text).not.toMatch(/\b(EUR|USD)\b/);
  });
});

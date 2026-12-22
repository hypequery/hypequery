import { describe, expect, it } from "vitest";
import type { ProtocolDeploymentContract } from "@hypequery/protocol";
import type { DiscoveredSchema, DiscoveredTable } from "@hypequery/onboard-engine/introspection";
import type { SemanticObservation } from "@hypequery/onboard-engine/column-semantics-types";
import { numberFindings } from "./number-findings";
import { ratesTable } from "./currency-findings";

const column = (name: string, type: string, stats?: { distinct: number; samples?: string[] }) => ({
  name,
  type,
  comment: "",
  supported: true,
  ...(stats ? { stats } : {}),
});
const table = (name: string, columns: unknown[]) =>
  ({ name, comment: "", supported: true, columns }) as unknown as DiscoveredTable;
const invoices = (currency = column("currency", "LowCardinality(String)", { distinct: 11 })) =>
  table("invoices", [
    column("tenant_id", "String"),
    column("amount", "Decimal(18, 2)"),
    column("quantity", "UInt32"),
    currency,
  ]);
const schema = (tables: DiscoveredTable[], observations: Partial<SemanticObservation>[] = []) =>
  ({
    database: "hq_saas",
    truncated: false,
    tables,
    ...(observations.length ? { columnSemantics: { observations } } : {}),
  }) as unknown as DiscoveredSchema;
const contract = (tenant: object = { kind: "not-required" }, measure: object = {}) =>
  ({
    kind: "hypequery-deployment",
    version: 2,
    datasets: [
      {
        name: "invoices",
        source: "invoices",
        tenant,
        dimensions: [],
        filters: [],
        relationships: [],
        measures: [
          { name: "revenue", aggregation: "sum", field: "amount", filters: [], ...measure },
          { name: "units", aggregation: "sum", field: "quantity", filters: [] },
        ],
      },
    ],
  }) as unknown as ProtocolDeploymentContract;
const perTenant = (maxDistinct: number): Partial<SemanticObservation> => ({
  table: "invoices",
  column: "currency",
  check: "T1",
  status: maxDistinct > 1 ? "finding" : "observed",
  groups: [],
  perTenant: { column: "tenant_id", tenants: 40, maxDistinct },
});
const tenantScoped = { kind: "required", field: "tenant_id" };

describe("currency findings (C1)", () => {
  it("finds a currency column by its values when its name doesn't say so", () => {
    const ccy = column("ccy", "String", { distinct: 2, samples: ["EUR", "USD"] });
    const [mixed] = numberFindings(schema([invoices(ccy)]), contract());
    expect(mixed).toMatchObject({
      kind: "mixed-units",
      column: "ccy",
      measures: ["invoices.revenue"],
    });
    expect(mixed!.ask!.options).toContain("Split totals by currency");
    // Country codes are three capitals too, but not currencies.
    const country = column("iso_code", "String", { distinct: 3, samples: ["USA", "GBR", "DEU"] });
    expect(numberFindings(schema([invoices(country)]), contract())).toEqual([]);
  });

  it("records one currency on the measures instead of asking", () => {
    const one = column("currency", "LowCardinality(String)", { distinct: 1, samples: ["EUR"] });
    const [finding] = numberFindings(schema([invoices(one)]), contract());
    expect(finding).toMatchObject({
      id: "currency:invoices.currency",
      kind: "currency",
      measures: ["invoices.revenue"],
      fix: { label: "Record EUR" },
      addressed: false,
    });
    expect(finding!.ask).toBeUndefined();
    expect(finding!.effect).toContain("€12,044");
    expect(finding!.fix!.request).toMatch(/Without asking, set currency EUR/);
    // Once recorded, there is nothing left to say.
    expect(numberFindings(schema([invoices(one)]), contract({}, { currency: "EUR" }))).toEqual([]);
  });

  it("stops asking once the business profile records a choice about the column", () => {
    const one = column("currency", "LowCardinality(String)", { distinct: 1, samples: ["GBP"] });
    const kept = { caveats: ["invoices.currency was reviewed and kept as it is."] };
    const [finding] = numberFindings(schema([invoices(one)]), contract(), kept);
    expect(finding).toMatchObject({ id: "currency:invoices.currency", addressed: true });
  });

  it("doesn't treat a whole-number count beside a currency as money, unless its name says money", () => {
    const one = column("currency", "LowCardinality(String)", { distinct: 1, samples: ["GBP"] });
    const bookings = table("bookings", [
      column("fare", "Decimal(10, 2)"),
      column("checked_bags", "UInt8"),
      column("fare_pence", "Nullable(UInt64)"),
      one,
    ]);
    const measures = [
      { name: "fare_revenue", aggregation: "sum", field: "fare", filters: [] },
      { name: "checked_bags_total", aggregation: "sum", field: "checked_bags", filters: [] },
      { name: "fare_in_pence", aggregation: "sum", field: "fare_pence", filters: [] },
    ];
    const model = {
      kind: "hypequery-deployment",
      version: 2,
      datasets: [
        {
          name: "bookings",
          source: "bookings",
          tenant: { kind: "not-required" },
          dimensions: [],
          filters: [],
          relationships: [],
          measures,
        },
      ],
    } as unknown as ProtocolDeploymentContract;
    const [finding] = numberFindings(schema([bookings]), model);
    expect(finding).toMatchObject({
      kind: "currency",
      measures: ["bookings.fare_revenue", "bookings.fare_in_pence"],
    });
  });

  it("reads the one currency from the column check's dictionary", () => {
    const plain = column("ccy", "String");
    const dictionary = {
      table: "invoices",
      column: "ccy",
      check: "dictionary" as const,
      groups: [
        { value: "GBP", rows: 40, aggregate: "40", populatedRows: 40, rowSharePercent: 100 },
      ],
    };
    const [finding] = numberFindings(schema([invoices(plain)], [dictionary]), contract());
    expect(finding).toMatchObject({ kind: "currency", fix: { label: "Record GBP" } });
  });

  it("doesn't ask when each tenant of a tenant-scoped dataset uses one currency", () => {
    const tenants = (max: number) =>
      numberFindings(schema([invoices()], [perTenant(max)]), contract(tenantScoped));
    expect(tenants(1)).toEqual([]);
    expect(tenants(2).map((finding) => finding.kind)).toEqual(["mixed-units"]);
    // Without the check, or when the dataset isn't tenant-scoped, it still asks.
    expect(numberFindings(schema([invoices()]), contract(tenantScoped))).toHaveLength(1);
    expect(numberFindings(schema([invoices()], [perTenant(1)]), contract())).toHaveLength(1);
  });

  it("splits and labels mixed totals when there is no rates table", () => {
    const [mixed] = numberFindings(schema([invoices()]), contract());
    expect(mixed!.fix!.request).toContain("mixed currencies, not converted");
  });

  it("offers converting with a rates table, through a ClickHouse view", () => {
    const fx = table("fx_rates", [
      column("day", "Date"),
      column("currency", "LowCardinality(String)", { distinct: 11 }),
      column("to_currency", "LowCardinality(String)", { distinct: 1, samples: ["EUR"] }),
      column("rate", "Float64"),
    ]);
    const [mixed] = numberFindings(schema([invoices(), fx]), contract());
    expect(mixed!.ask).toMatchObject({
      options: ["Convert to EUR with fx_rates", "Split totals by currency", "Leave as is"],
      recommended: "Convert to EUR with fx_rates",
    });
    expect(mixed!.ask!.explains!["Convert to EUR with fx_rates"]).toMatch(/ClickHouse view/);
    expect(mixed!.fix!.request).toMatch(/CREATE VIEW SQL/);
    expect(mixed!.fix!.request).toContain("fx.day");
  });

  it("only takes tables with a rate, a date and a currency key as rates", () => {
    const rates = (columns: unknown[], name = "exchange_rates") =>
      ratesTable(schema([table(name, columns)]), "invoices");
    expect(
      rates([column("date", "Date"), column("base", "String"), column("rate_to_usd", "Float64")]),
    ).toMatchObject({ table: "exchange_rates", code: "USD", rate: "rate_to_usd" });
    expect(rates([column("date", "Date"), column("rate", "Float64")])).toBeUndefined();
    expect(
      rates(
        [column("date", "Date"), column("source", "String"), column("rate", "Float64")],
        "campaigns",
      ),
    ).toBeUndefined();
  });
});

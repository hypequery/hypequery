import { describe, expect, it } from "vitest";
import type { DiscoveredSchema } from "@hypequery/onboard-engine/introspection";
import {
  tablesForDescription,
  partModifiedTime,
  preselectedTables,
  setupRequest,
  setupTables,
  storedSize,
} from "./setup";

const column = (name: string, type: string, supported = true) => ({
  name,
  type,
  comment: "",
  supported,
});
const schema: DiscoveredSchema = {
  database: "analytics",
  truncated: false,
  tables: [
    {
      name: "countries",
      comment: "lookup",
      supported: true,
      columns: [column("code", "String"), column("name", "String")],
    },
    {
      engine: "ReplacingMergeTree",
      rows: 42000,
      name: "orders",
      comment: "one row per order",
      supported: true,
      columns: [column("amount", "Decimal(18, 2)"), column("created_at", "DateTime")],
    },
    {
      name: "events",
      comment: "",
      supported: true,
      columns: [
        column("value", "Float64"),
        column("at", "DateTime64(3)"),
        column("tags", "Array(String)", false),
        column("user", "String"),
      ],
    },
    { name: "bad table", comment: "", supported: false, columns: [] },
  ],
};

describe("setup tables", () => {
  it("offers supported tables, central ones first, and preselects those", () => {
    const tables = setupTables(schema);
    expect(tables.map((table) => [table.name, table.central, table.columns])).toEqual([
      ["events", true, 3],
      ["orders", true, 2],
      ["countries", false, 2],
    ]);
    expect(preselectedTables(tables)).toEqual(["events", "orders"]);
    expect(tables.find((table) => table.name === "orders")).toMatchObject({
      engine: "ReplacingMergeTree",
      rows: 42000,
    });
  });

  it("groups several databases, the default first, and matches descriptions on table names", () => {
    const tables = setupTables({
      ...schema,
      databases: ["analytics", "crm"],
      tables: [
        ...schema.tables,
        {
          name: "crm.accounts",
          database: "crm",
          comment: "",
          supported: true,
          columns: [column("mrr", "Float64"), column("signed_at", "DateTime")],
        },
      ],
    });
    expect(tables.map((table) => [table.name, table.database])).toEqual([
      ["events", "analytics"],
      ["orders", "analytics"],
      ["countries", "analytics"],
      ["crm.accounts", "crm"],
    ]);
    expect(tablesForDescription(tables, "We track MRR across our accounts.")[0]).toBe(
      "crm.accounts",
    );
  });

  it("falls back to the largest tables when none look central", () => {
    const flat = setupTables({ ...schema, tables: [schema.tables[0]!] });
    expect(preselectedTables(flat)).toEqual(["countries"]);
  });
});

describe("setupRequest", () => {
  it("keeps the person's words and adds audiences and tables in plain sentences", () => {
    expect(
      setupRequest({
        description: "We sell outdoor gear in the EU.",
        audiences: ["agents", "dashboards"],
        tables: ["orders", "customers"],
      }),
    ).toBe(
      "We sell outdoor gear in the EU.\n\nWho will query this API: Product dashboards, AI agents.\n\nDraft a data model from these tables: orders, customers.",
    );
    expect(setupRequest({ description: "Hi", audiences: [], tables: ["orders"] })).toBe(
      "Hi\n\nDraft a data model from these tables: orders.",
    );
  });
});

describe("enriched selection", () => {
  it("excludes aggregate states from every automatic selection path while explaining why", () => {
    const aggregate = {
      ...schema.tables[1]!,
      name: "dau_states",
      engine: "SharedAggregatingMergeTree",
      columns: [
        column("users", "AggregateFunction(quantiles(0.5, 0.9), Float64)", false),
        column("day", "Date"),
        column("value", "UInt64"),
      ],
    };
    const tables = setupTables({ ...schema, tables: [aggregate, schema.tables[0]!] });
    expect(tables.find((table) => table.name === "dau_states")?.blocked).toMatch(
      /pre-calculated results/,
    );
    expect(preselectedTables(tables)).toEqual(["countries"]);
    expect(preselectedTables(setupTables({ ...schema, tables: [aggregate] }))).toEqual([]);
    expect(
      setupTables({ ...schema, tables: [{ ...aggregate, engine: "MergeTree" }] })[0]?.blocked,
    ).toBeTruthy();
  });
  it("keeps zero counts and metadata without claiming modification proves event freshness", () => {
    expect(
      setupTables({
        ...schema,
        tables: [
          { ...schema.tables[1]!, rows: 0, bytes: 0, lastPartModifiedAt: "2026-10-23T10:00:00Z" },
        ],
      })[0],
    ).toMatchObject({ rows: 0, bytes: 0, lastPartModifiedAt: "2026-10-23T10:00:00Z" });
  });
  it("labels priority metrics and a period/source anchor as user statements pending verification", () => {
    const request = setupRequest({
      description: "SaaS",
      audiences: [],
      tables: ["orders"],
      priorityMetrics: "MRR",
      anchor: { metric: "MRR", value: "42000 USD", period: "September 2026", source: "Stripe" },
    });
    expect(request).toContain("User-stated priority metrics (unverified): MRR");
    expect(request).toContain("not measured truth");
    expect(request).toContain("period: September 2026; source: Stripe");
    expect(request).toContain("Verify independently");
  });
});

describe("table metadata labels", () => {
  it("formats stored size in binary units", () => {
    expect(storedSize(0)).toBe("0 B");
    expect(storedSize(1536)).toBe("1.5 KB");
    expect(storedSize(5 * 1024 ** 3)).toBe("5.0 GB");
  });
  it("shows discovery's ISO part time to the minute in UTC", () => {
    expect(partModifiedTime("2026-10-23T10:00:00Z")).toBe("2026-10-23 10:00 UTC");
  });
});

describe("tablesForDescription", () => {
  const table = (name: string, central = false) => ({
    name,
    database: "default",
    note: "",
    columns: 3,
    central,
  });
  it("ticks tables named in the description first, then the central ones", () => {
    expect(
      tablesForDescription(
        [table("events", true), table("subscriptions"), table("invoice_lines"), table("users")],
        "B2B SaaS. We watch MRR from our subscriptions and invoices.",
      ),
    ).toEqual(["subscriptions", "invoice_lines", "events"]);
  });
});

import { describe, expect, it } from "vitest";

import { sourceDatabaseWarnings } from "./source-databases";

const datasets = [
  { name: "events", source: "events" },
  { name: "orders", source: "analytics.orders" },
  { name: "accounts", source: "crm.accounts" },
];

describe("sourceDatabaseWarnings", () => {
  it("warns once per dataset whose source names a database outside the list", () => {
    expect(
      sourceDatabaseWarnings(datasets, { database: "analytics", databases: ["analytics"] }),
    ).toEqual([
      "Dataset accounts reads crm.accounts, but the connection lists only analytics. " +
        "hypequery can't discover or draft from crm; queries still run if the ClickHouse user can read it.",
    ]);
  });

  it("accepts bare sources and every listed database", () => {
    expect(
      sourceDatabaseWarnings(datasets, { database: "analytics", databases: ["analytics", "crm"] }),
    ).toEqual([]);
  });

  it("treats an empty list as just the default database", () => {
    expect(sourceDatabaseWarnings(datasets, { database: "analytics", databases: [] })).toHaveLength(
      1,
    );
  });

  it("names every listed database", () => {
    const [warning] = sourceDatabaseWarnings([{ name: "x", source: "billing.invoices" }], {
      database: "analytics",
      databases: ["analytics", "crm", "web"],
    });
    expect(warning).toContain("lists only analytics, crm and web.");
  });

  it("says nothing without a connection", () => {
    expect(sourceDatabaseWarnings(datasets, null)).toEqual([]);
  });
});

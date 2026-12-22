import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { checkJoinCandidates } from "./join-candidates";
import type { DiscoveredColumn, DiscoveredSchema, DiscoveredTable } from "./introspection";
const column = (name: string, type = "UInt64"): DiscoveredColumn => ({
  name,
  type,
  comment: "",
  supported: true,
});
const table = (name: string, columns: DiscoveredColumn[]): DiscoveredTable => ({
  name,
  columns,
  supported: true,
  comment: "",
  engine: "MergeTree",
});
const base = (): DiscoveredSchema => ({
  database: "default",
  truncated: false,
  tables: [
    table("orders", [column("id"), column("customer_id")]),
    table("customers", [column("id")]),
  ],
});
async function run(schema: DiscoveredSchema, setup: string) {
  const directory = mkdtempSync(join(tmpdir(), "hq-join-candidates-"));
  const execute = (sql: string) =>
    execFileSync(
      process.env.CLICKHOUSE_LOCAL_BINARY!,
      ["local", "--path", directory, "--multiquery", "--query", sql],
      { encoding: "utf8", timeout: 15_000 },
    );
  try {
    execute(setup);
    return await checkJoinCandidates(
      schema,
      schema.tables.map((item) => item.name),
      async (sql) => execute(sql),
    );
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}
const setup =
  "CREATE TABLE orders (id UInt64, customer_id UInt64) ENGINE = MergeTree ORDER BY id; CREATE TABLE customers (id UInt64) ENGINE = MergeTree ORDER BY id; INSERT INTO orders SELECT number, 100 + number % 40 FROM numbers(80); INSERT INTO customers SELECT 100 + number FROM numbers(40);";
describe.skipIf(!process.env.CLICKHOUSE_LOCAL_BINARY)(
  "join inference SQL on real ClickHouse",
  () => {
    it("measures complete-parent uniqueness and sampled child containment for a many-to-one candidate", async () => {
      const report = await run(base(), setup);
      const candidate = report.candidates.find((item) => item.child.column === "customer_id");
      expect(candidate).toMatchObject({
        outcome: "proposed",
        cardinality: "N:1",
        containment: 1,
        parentUniqueness: 1,
        // customer_id names customers: the decoy guard's range work isn't needed.
        denseIntegerDecoy: false,
      });
      expect(candidate?.proof?.result).toMatchObject({
        child_rows: 80,
        child_keys: 40,
        matched_keys: 40,
        parent_rows: 40,
        parent_keys: 40,
      });
      expect(candidate?.proof?.result).not.toHaveProperty("child_span");
      expect(candidate?.decision).toBeUndefined();
    });
    it("retains measured orphan coverage while refusing many-to-many joins", async () => {
      const orphans = await run(base(), setup.replace("FROM numbers(40);", "FROM numbers(30);"));
      expect(orphans.candidates.find((item) => item.child.column === "customer_id")).toMatchObject({
        outcome: "proposed",
        containment: 0.75,
      });
      const duplicated = await run(
        base(),
        `${setup} INSERT INTO customers SELECT 100 + number FROM numbers(40);`,
      );
      expect(
        duplicated.candidates.find((item) => item.child.column === "customer_id"),
      ).toMatchObject({ outcome: "rejected", cardinality: "N:M", parentUniqueness: 0.5 });
    });
    it("rejects overlapping dense ID sequences whose correlated attributes disagree, without returning those values", async () => {
      const previous = base();
      const schema: DiscoveredSchema = {
        ...previous,
        tables: [
          table("orders", [column("id"), column("email", "String")]),
          table("customers", [column("id"), column("email", "String")]),
        ],
      };
      const report = await run(
        schema,
        "CREATE TABLE orders (id UInt64, email String) ENGINE = MergeTree ORDER BY id; CREATE TABLE customers (id UInt64, email String) ENGINE = MergeTree ORDER BY id; INSERT INTO orders SELECT number, concat('private-order-',toString(number),'@example.test') FROM numbers(40); INSERT INTO customers SELECT number, concat('private-customer-',toString(number),'@example.test') FROM numbers(40);",
      );
      expect(report.candidates.find((item) => item.child.column === "id")).toMatchObject({
        outcome: "rejected",
        denseIntegerDecoy: true,
        attributeAgreement: { column: "email", share: 0 },
      });
      expect(JSON.stringify(report)).not.toContain("@example.test");
    });
    it("diagnoses current parent rows with FINAL and doesn't block a parent read as current rows", async () => {
      const previous = base();
      const schema: DiscoveredSchema = {
        ...previous,
        tables: [
          previous.tables[0]!,
          {
            ...previous.tables[1]!,
            engine: "ReplacingMergeTree",
            engineMetadata: {
              family: "ReplacingMergeTree",
              versionColumn: "version",
              deletedColumn: "deleted",
            },
            columns: [column("id"), column("version"), column("deleted", "UInt8")],
          },
        ],
      };
      const report = await run(
        schema,
        "CREATE TABLE orders (id UInt64, customer_id UInt64) ENGINE = MergeTree ORDER BY id; CREATE TABLE customers (id UInt64, version UInt64, deleted UInt8) ENGINE = ReplacingMergeTree(version,deleted) ORDER BY id; SET optimize_on_insert = 0; INSERT INTO orders SELECT number,100+number%40 FROM numbers(80); INSERT INTO customers SELECT 100+number,1,0 FROM numbers(40); INSERT INTO customers SELECT 100+number,2,number=39 FROM numbers(40);",
      );
      const candidate = report.candidates.find((item) => item.child.column === "customer_id");
      expect(candidate).toMatchObject({
        outcome: "proposed",
        containment: 0.975,
        parentUniqueness: 1,
      });
      // Read as current rows, a versioned parent joins like any other table.
      expect(candidate?.acceptanceBlocked).toBeUndefined();
    });
  },
);

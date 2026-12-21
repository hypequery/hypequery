import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeAll, afterAll, describe, expect, it } from "vitest";
import { runColumnSemantics } from "./column-semantics";
import {
  semanticsSchema as schema,
  semanticsContract as contract,
} from "./testing/column-semantics-fixture";
let directory: string;
const binary = process.env.CLICKHOUSE_LOCAL_BINARY;
const query = async (sql: string) =>
  execFileSync(
    binary!,
    [
      "local",
      "--path",
      directory,
      "--max_threads",
      "2",
      "--background_schedule_pool_size",
      "2",
      "--multiquery",
      "--query",
      sql,
    ],
    { encoding: "utf8", timeout: 10_000, stdio: ["pipe", "pipe", "pipe"] },
  );
describe.skipIf(!binary)("column semantics on real ClickHouse", () => {
  beforeAll(async () => {
    directory = mkdtempSync(join(tmpdir(), "hq-n19-"));
    await query(
      "CREATE TABLE sales(amount Decimal(20,2),currency LowCardinality(String),status LowCardinality(String),customer_email String,period UInt32) ENGINE=MergeTree PARTITION BY period ORDER BY period; INSERT INTO sales VALUES (10,'USD','paid','alice@example.com',202610),(20,'EUR','PAID ','bob@example.com',202610),(-5,'USD','void','carl@example.com',202610),(1000,'GBP','old','dave@example.com',202001);",
    );
  });
  afterAll(() => {
    if (directory) rmSync(directory, { recursive: true, force: true });
  });
  it("measures sampled unit/status contributions in the recent partition and proposes case variants", async () => {
    const report = await runColumnSemantics(schema, contract, ["sales"], query, Date.now, [
      { dataset: "sales", measure: "revenue", column: "currency" },
    ]);
    const units = report.observations.find((observation) => observation.check === "M3")!;
    expect(units.status).toBe("finding");
    expect(units.sampledRows).toBe(3);
    expect(units.groups).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ value: "USD", rows: 2, aggregate: "5" }),
        expect.objectContaining({ value: "EUR", rows: 1, aggregate: "20" }),
      ]),
    );
    const status = report.observations.find((observation) => observation.check === "M4")!;
    expect(status.status).toBe("observed");
    expect(status.variants[0]?.slice().sort()).toEqual(["PAID ", "paid"]);
    expect(JSON.stringify(report)).not.toContain("alice@example.com");
    expect(JSON.stringify(report)).not.toContain('"GBP"');
  });
  it("honors the measure's fixed filter before measuring unit mix", async () => {
    const filtered = {
      ...contract,
      datasets: contract.datasets.map((dataset) => ({
        ...dataset,
        measures: dataset.measures.map((measure) => ({
          ...measure,
          filters: [
            {
              kind: "comparison",
              operator: "eq",
              left: { kind: "reference", name: "currency" },
              right: { kind: "literal", value: "USD" },
            },
          ],
        })),
      })),
    } as unknown as typeof contract;
    const report = await runColumnSemantics(schema, filtered, ["sales"], query, Date.now, [
      { dataset: "sales", measure: "revenue", column: "currency" },
    ]);
    const units = report.observations.find((observation) => observation.check === "M3")!;
    expect(units.status).toBe("observed");
    expect(units.groups).toMatchObject([{ value: "USD", rows: 2, aggregate: "5" }]);
  });
  it("drops dictionaries and raw proof when stored status values contain personal data", async () => {
    await query(
      "INSERT INTO sales VALUES(1,'USD','private@example.com','hidden@example.com',202610)",
    );
    const report = await runColumnSemantics(schema, contract, ["sales"], query);
    expect(
      report.observations
        .filter((observation) => observation.column === "status")
        .every(
          (observation) =>
            observation.status === "skipped" &&
            observation.groups.length === 0 &&
            observation.proof === null,
        ),
    ).toBe(true);
    expect(JSON.stringify(report)).not.toContain("private@example.com");
  });
});

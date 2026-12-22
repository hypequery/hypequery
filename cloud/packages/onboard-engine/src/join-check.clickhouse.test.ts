import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { checkJoinCandidates } from "./join-candidates";
import { checkJoin } from "./join-check";
import type { DiscoveredColumn, DiscoveredSchema, DiscoveredTable } from "./introspection";

/**
 * The two `hq_feedback` cases from the 2026-11-02 re-test, in miniature:
 * booking refs reused across flights (99% unique), and customer refs that
 * match subscribers only for one source of project.
 */
const column = (name: string, type = "UInt64"): DiscoveredColumn => ({
  name,
  type,
  comment: "",
  supported: true,
});
const table = (
  name: string,
  columns: DiscoveredColumn[],
  sortingKey?: string,
): DiscoveredTable => ({
  name,
  columns,
  supported: true,
  comment: "",
  engine: "MergeTree",
  ...(sortingKey ? { sortingKey } : {}),
});
const SOURCE = "Enum8('survey' = 1, 'tickets' = 2)";
const schema: DiscoveredSchema = {
  database: "default",
  truncated: false,
  tables: [
    table("responses", [
      column("response_id"),
      column("project_id", "UInt32"),
      column("booking_ref", "Nullable(FixedString(6))"),
      column("customer_ref", "Nullable(String)"),
    ]),
    table("bookings", [column("booking_ref", "FixedString(6)"), column("flight_id", "String")]),
    table("projects", [column("project_id", "UInt32"), column("source", SOURCE)], "project_id"),
    table("subscribers", [column("subscriber_id", "String")], "subscriber_id"),
  ],
};
// 1,000 booking refs, 10 of them reused on a second flight (99.0% unique). Responses: 20 projects,
// even ones are tickets (telco: BL- refs that are subscribers), odd ones surveys (numeric refs).
const setup = `
CREATE TABLE bookings (booking_ref FixedString(6), flight_id String) ENGINE = MergeTree ORDER BY (flight_id, booking_ref);
INSERT INTO bookings SELECT leftPad(toString(number), 6, '0'), 'F1' FROM numbers(1000);
INSERT INTO bookings SELECT leftPad(toString(number), 6, '0'), 'F2' FROM numbers(10);
CREATE TABLE projects (project_id UInt32, source ${SOURCE}) ENGINE = MergeTree ORDER BY project_id;
INSERT INTO projects SELECT number, if(number % 2 = 0, 'tickets', 'survey') FROM numbers(20);
CREATE TABLE subscribers (subscriber_id String) ENGINE = MergeTree ORDER BY subscriber_id;
INSERT INTO subscribers SELECT concat('BL-', toString(number)) FROM numbers(500);
CREATE TABLE responses (response_id UInt64, project_id UInt32, booking_ref Nullable(FixedString(6)), customer_ref Nullable(String)) ENGINE = MergeTree ORDER BY response_id;
INSERT INTO responses SELECT number, number % 20, leftPad(toString(number % 1000), 6, '0'), if(number % 2 = 0, concat('BL-', toString(number % 400)), toString(900000 + number % 400)) FROM numbers(2000);
`;
function clickhouse() {
  const directory = mkdtempSync(join(tmpdir(), "hq-join-check-"));
  const execute = (sql: string) =>
    execFileSync(
      process.env.CLICKHOUSE_LOCAL_BINARY!,
      ["local", "--path", directory, "--multiquery", "--query", sql],
      { encoding: "utf8", timeout: 15_000 },
    );
  execute(setup);
  return {
    query: async (sql: string) => execute(sql),
    done: () => rmSync(directory, { recursive: true, force: true }),
  };
}

describe.skipIf(!process.env.CLICKHOUSE_LOCAL_BINARY)("join checks on real ClickHouse", () => {
  it("refuses a 99% unique booking_ref as a many-to-one key and says how many repeat", async () => {
    const db = clickhouse();
    try {
      const report = await checkJoinCandidates(
        schema,
        schema.tables.map((item) => item.name),
        db.query,
      );
      const candidate = report.candidates.find(
        (item) => item.child.table === "responses" && item.parent.table === "bookings",
      );
      expect(candidate).toMatchObject({ outcome: "rejected", repeatedParentKeys: 10 });
      expect(candidate!.parentUniqueness).toBeCloseTo(1000 / 1010);
      // Responses carrying the 10 reused refs (2 each in 2,000 rows) join twice.
      expect(candidate!.fanOutRows).toBe(20);
      expect(candidate!.reason).toContain("10 booking_ref values repeat in bookings (99% unique)");
      expect(candidate!.reason).toContain("20 of 2,000 sampled responses rows");

      const check = await checkJoin(
        schema,
        {
          child: { table: "responses", column: "booking_ref" },
          parent: { table: "bookings", column: "booking_ref" },
        },
        db.query,
      );
      expect(check).toMatchObject({
        status: "measured",
        unique: false,
        repeatedKeys: 10,
        parentRows: 1010,
        parentKeys: 1000,
        containment: 1,
        fanOutRows: 20,
      });
      // Counts and SQL only: no sampled key value is returned.
      expect(JSON.stringify(check)).not.toContain("000001");
    } finally {
      db.done();
    }
  });

  it("reports that customer_ref matches subscribers only for one project source", async () => {
    const db = clickhouse();
    try {
      const report = await checkJoinCandidates(
        schema,
        schema.tables.map((item) => item.name),
        db.query,
      );
      const candidate = report.candidates.find(
        (item) => item.child.column === "customer_ref" && item.parent.table === "subscribers",
      );
      expect(candidate).toMatchObject({
        sources: ["key"],
        parentUniqueness: 1,
        split: { table: "projects", column: "source", conditional: true },
      });
      expect(candidate!.containment).toBeCloseTo(0.5);
      expect(candidate!.reason).toContain("only where projects.source is tickets");

      const check = await checkJoin(
        schema,
        {
          child: { table: "responses", column: "customer_ref" },
          parent: { table: "subscribers", column: "subscriber_id" },
          split: {
            table: "projects",
            column: "source",
            via: { childColumn: "project_id", parentColumn: "project_id" },
          },
        },
        db.query,
      );
      expect(check.unique).toBe(true);
      expect(check.split?.conditional).toBe(true);
      expect(check.split?.groups).toEqual(
        expect.arrayContaining([
          { value: "tickets", childRows: 1000, matchedRows: 1000 },
          { value: "survey", childRows: 1000, matchedRows: 0 },
        ]),
      );
      expect(check.reason).toContain("the match depends on projects.source");
    } finally {
      db.done();
    }
  });
});

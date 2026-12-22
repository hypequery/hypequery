import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { settledJoins } from "@/lib/semantic-draft/setup/pre-draft";
import { joinQuerySettings } from "@hypequery/onboard-engine/join-candidate-runner";
import { checkJoinCandidates, type JoinCandidate } from "@hypequery/onboard-engine/join-candidates";
import { checkJoin, joinProblem } from "@hypequery/onboard-engine/join-check";
import type { JoinQuery } from "@hypequery/onboard-engine/join-sql";
import type {
  DiscoveredColumn,
  DiscoveredSchema,
  DiscoveredTable,
} from "@hypequery/onboard-engine/introspection";

/**
 * The 2026-11-02 `hq_feedback` re-test joins, as ClickHouse fixtures
 * shaped like the downloaded sample: parents of 218k to 2.5M rows, booking
 * refs reused across flights in a parent sorted by (flight_id, booking_ref),
 * customer refs that match subscribers only for some project sources (and
 * only those in the newest partition), and an order ref into another
 * database. Every probe runs under the runner's own caps, sized per query,
 * so a read beyond the plan throws instead of passing.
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
  rows: number,
  extra: Partial<DiscoveredTable> = {},
): DiscoveredTable => ({
  name,
  columns,
  supported: true,
  comment: "",
  engine: "MergeTree",
  rows,
  ...extra,
});
const monthly = (recentPartitionId: string) => ({
  partitionKey: "toYYYYMM(submitted_at)",
  recentPartitionId,
});

function clickhouse(setup: string, database?: string) {
  const directory = mkdtempSync(join(tmpdir(), "hq-join-measurement-"));
  const run = (sql: string, flags: string[] = [], inDatabase = true) =>
    execFileSync(
      process.env.CLICKHOUSE_LOCAL_BINARY!,
      [
        "local",
        "--path",
        directory,
        ...(database && inDatabase ? [`--database=${database}`] : []),
        ...flags,
        "--multiquery",
        "--query",
        sql,
      ],
      { encoding: "utf8", timeout: 60_000, maxBuffer: 1 << 24 },
    );
  run(setup, [], false);
  const caps: { maxRowsRead: number }[] = [];
  // The production settings, as command-line settings: readonly 2, threads, memory, read caps.
  const query: JoinQuery = async (sql, timeoutMs, limits) => {
    if (limits) caps.push(limits);
    const settings = Object.entries(joinQuerySettings(timeoutMs, limits)).map(
      ([name, value]) => `--${name}=${value}`,
    );
    return run(sql, settings);
  };
  return { query, caps, done: () => rmSync(directory, { recursive: true, force: true }) };
}
const find = (candidates: readonly JoinCandidate[], child: string, parent: string) =>
  candidates.find(
    (item) =>
      `${item.child.table}.${item.child.column}` === child &&
      `${item.parent.table}.${item.parent.column}` === parent,
  );

describe.skipIf(!process.env.CLICKHOUSE_LOCAL_BINARY)("join measurement at size", () => {
  it("measures parent uniqueness on tables past the old 1M-row read cap, once per check", async () => {
    // Responses are 2.5M rows here (94k in the sample, where FINAL and repeated CTE reads still
    // went past 1M); comment_topics re-codes write version 2, so it is read as current rows.
    const schema: DiscoveredSchema = {
      database: "default",
      truncated: false,
      tables: [
        table("responses", [column("response_id")], 2_500_000, monthly("202609")),
        table(
          "comments",
          [column("comment_id"), column("response_id")],
          300_000,
          monthly("202609"),
        ),
        table(
          "comment_topics",
          [column("comment_id"), column("topic_id", "UInt32"), column("version", "UInt32")],
          400_000,
          {
            ...monthly("202609"),
            engine: "ReplacingMergeTree",
            sortingKey: "topic_id, comment_id",
            engineMetadata: { family: "ReplacingMergeTree", versionColumn: "version" },
          },
        ),
        table(
          "flights",
          [
            column("flight_id", "String"),
            column("status", "Enum8('arrived' = 1, 'cancelled' = 2)"),
          ],
          27_016,
          { partitionKey: "toYYYYMM(scheduled_departure)", recentPartitionId: "202609" },
        ),
        table(
          "bookings",
          [column("booking_ref", "FixedString(6)"), column("flight_id", "String")],
          218_006,
        ),
      ],
    };
    const db = clickhouse(`
CREATE TABLE responses (response_id UInt64, submitted_at DateTime('UTC')) ENGINE = MergeTree PARTITION BY toYYYYMM(submitted_at) ORDER BY (submitted_at, response_id);
INSERT INTO responses SELECT number, toDateTime('2025-10-01 00:00:00', 'UTC') + toIntervalSecond(intDiv(number * 31536000, 2500000)) FROM numbers(2500000);
CREATE TABLE comments (comment_id UInt64, response_id UInt64, submitted_at DateTime('UTC')) ENGINE = MergeTree PARTITION BY toYYYYMM(submitted_at) ORDER BY (submitted_at, comment_id);
INSERT INTO comments SELECT number, (number * 7) % 2500000, toDateTime('2025-10-01 00:00:00', 'UTC') + toIntervalSecond(intDiv(number * 31536000, 300000)) FROM numbers(300000);
CREATE TABLE comment_topics (comment_id UInt64, topic_id UInt32, version UInt32, submitted_at DateTime('UTC')) ENGINE = ReplacingMergeTree(version) PARTITION BY toYYYYMM(submitted_at) ORDER BY (topic_id, comment_id);
INSERT INTO comment_topics SELECT intDiv(number, 2), number % 40, 1, toDateTime('2025-10-01 00:00:00', 'UTC') + toIntervalSecond(intDiv(number * 31536000, 400000)) FROM numbers(400000);
INSERT INTO comment_topics SELECT intDiv(number, 2), number % 40, 2, toDateTime('2025-10-01 00:00:00', 'UTC') + toIntervalSecond(intDiv(number * 31536000, 400000)) FROM numbers(20000);
CREATE TABLE flights (flight_id String, status Enum8('arrived' = 1, 'cancelled' = 2), scheduled_departure DateTime('UTC')) ENGINE = MergeTree PARTITION BY toYYYYMM(scheduled_departure) ORDER BY (scheduled_departure, flight_id);
INSERT INTO flights SELECT concat('FL', toString(number)), if(number % 25 = 0, 'cancelled', 'arrived'), toDateTime('2025-10-01 00:00:00', 'UTC') + toIntervalSecond(intDiv(number * 31536000, 27016)) FROM numbers(27016);
CREATE TABLE bookings (booking_ref FixedString(6), flight_id String) ENGINE = MergeTree ORDER BY (flight_id, booking_ref);
INSERT INTO bookings SELECT leftPad(hex(number), 6, '0'), concat('FL', toString(number % 27016)) FROM numbers(218006);
`);
    try {
      const report = await checkJoinCandidates(
        schema,
        schema.tables.map((item) => item.name),
        db.query,
      );
      for (const [child, parent] of [
        ["comments.response_id", "responses.response_id"],
        ["comment_topics.comment_id", "comments.comment_id"],
        ["bookings.flight_id", "flights.flight_id"],
      ] as const) {
        const candidate = find(report.candidates, child, parent);
        expect(candidate, `${child} → ${parent}`).toMatchObject({
          outcome: "proposed",
          containment: 1,
          parentUniqueness: 1,
          repeatedParentKeys: 0,
        });
      }
      expect(
        find(report.candidates, "comments.response_id", "responses.response_id")!.proof!.result,
      ).toMatchObject({
        parent_rows: 2_500_000,
        parent_keys: 2_500_000,
      });
      // `flight_id` names flights, so the reverse direction isn't a candidate.
      expect(find(report.candidates, "flights.flight_id", "bookings.flight_id")).toBeUndefined();
      // Every cap was sized to its plan and none reached the ceiling.
      expect(db.caps.length).toBeGreaterThan(0);
      expect(Math.max(...db.caps.map((cap) => cap.maxRowsRead))).toBeLessThan(5_000_000);
    } finally {
      db.done();
    }
  }, 120_000);

  it("measures booking_ref against a parent sorted by (flight_id, booking_ref)", async () => {
    // 218,006 bookings, 1,489 refs reused on a second flight (99.3% unique), as in the sample.
    const schema: DiscoveredSchema = {
      database: "default",
      truncated: false,
      tables: [
        table(
          "responses",
          [
            column("response_id"),
            column("org_id", "UInt32"),
            column("country", "LowCardinality(String)"),
            column("booking_ref", "Nullable(FixedString(6))"),
          ],
          30_000,
        ),
        table(
          "bookings",
          [
            column("booking_ref", "FixedString(6)"),
            column("flight_id", "String"),
            column("country", "LowCardinality(String)"),
          ],
          218_006,
          { sortingKey: "flight_id, booking_ref" },
        ),
        table("organizations", [column("org_id", "UInt32")], 14, { sortingKey: "org_id" }),
      ],
    };
    const db = clickhouse(`
CREATE TABLE bookings (booking_ref FixedString(6), flight_id String, country LowCardinality(String)) ENGINE = MergeTree ORDER BY (flight_id, booking_ref);
INSERT INTO bookings SELECT leftPad(hex(number), 6, '0'), concat('FL', toString(number % 27016)), 'GB' FROM numbers(216517);
INSERT INTO bookings SELECT leftPad(hex(number * 97), 6, '0'), 'FL-REBOOKED', 'GB' FROM numbers(1489);
CREATE TABLE organizations (org_id UInt32) ENGINE = MergeTree ORDER BY org_id;
INSERT INTO organizations SELECT number FROM numbers(14);
CREATE TABLE responses (response_id UInt64, org_id UInt32, country LowCardinality(String), booking_ref Nullable(FixedString(6))) ENGINE = MergeTree ORDER BY (org_id, response_id);
INSERT INTO responses SELECT number, number % 14, 'GB', if(number % 14 = 3, leftPad(hex(number % 216517), 6, '0'), NULL) FROM numbers(30000);
`);
    try {
      const report = await checkJoinCandidates(
        schema,
        schema.tables.map((item) => item.name),
        db.query,
      );
      const candidate = find(report.candidates, "responses.booking_ref", "bookings.booking_ref");
      expect(candidate).toMatchObject({
        sources: ["name", "key"],
        outcome: "rejected",
        repeatedParentKeys: 1489,
      });
      expect(candidate!.reason).toContain(
        "1,489 booking_ref values repeat in bookings (99.3% unique)",
      );
      // Reference columns are checked; same-named descriptive columns such as country aren't.
      const children = report.candidates.map((item) => `${item.child.table}.${item.child.column}`);
      expect(children).toContain("responses.booking_ref");
      expect(children).not.toContain("responses.country");
    } finally {
      db.done();
    }
  }, 60_000);

  it("finds a customer_ref split that the newest partition doesn't show", async () => {
    // Twelve monthly partitions. The newest holds only ticket (telco) projects, whose refs are
    // subscribers; earlier months also hold survey projects, whose refs are retail customer ids.
    const SOURCE = "Enum8('survey' = 1, 'reviews' = 2, 'tickets' = 3)";
    const schema: DiscoveredSchema = {
      database: "default",
      truncated: false,
      tables: [
        table(
          "responses",
          [column("project_id", "UInt32"), column("customer_ref", "Nullable(String)")],
          60_000,
          monthly("202609"),
        ),
        table("projects", [column("project_id", "UInt32"), column("source", SOURCE)], 20, {
          sortingKey: "project_id",
        }),
        table("subscribers", [column("subscriber_id", "String")], 5_438, {
          sortingKey: "subscriber_id",
        }),
      ],
    };
    const db = clickhouse(`
CREATE TABLE projects (project_id UInt32, source ${SOURCE}) ENGINE = MergeTree ORDER BY project_id;
INSERT INTO projects SELECT number, multiIf(number < 10, 'tickets', number < 12, 'reviews', 'survey') FROM numbers(20);
CREATE TABLE subscribers (subscriber_id String) ENGINE = MergeTree ORDER BY subscriber_id;
INSERT INTO subscribers SELECT concat('BL-', toString(number)) FROM numbers(5438);
CREATE TABLE responses (project_id UInt32, customer_ref Nullable(String), submitted_at DateTime('UTC')) ENGINE = MergeTree PARTITION BY toYYYYMM(submitted_at) ORDER BY (project_id, submitted_at);
INSERT INTO responses SELECT number % 10, concat('BL-', toString(number % 5438)), toDateTime('2026-09-01 00:00:00', 'UTC') + toIntervalSecond(number) FROM numbers(5000);
INSERT INTO responses SELECT number % 20, if(number % 20 < 12, concat('BL-', toString(number % 5438)), toString(100000 + number % 3000)), toDateTime('2025-10-01 00:00:00', 'UTC') + toIntervalSecond(intDiv(number * 28944000, 55000)) FROM numbers(55000);
`);
    try {
      const report = await checkJoinCandidates(
        schema,
        schema.tables.map((item) => item.name),
        db.query,
      );
      const candidate = find(
        report.candidates,
        "responses.customer_ref",
        "subscribers.subscriber_id",
      )!;
      // Keys are sampled from every partition, so the older ones' misses show too.
      expect(candidate).toMatchObject({ outcome: "proposed", parentUniqueness: 1 });
      expect(candidate.containment).toBeGreaterThan(0.6);
      expect(candidate.containment).toBeLessThan(0.95);
      expect(candidate.split).toMatchObject({
        table: "projects",
        column: "source",
        conditional: true,
      });
      const groups = new Map(candidate.split!.groups.map((group) => [group.value, group]));
      expect(groups.get("survey")!.matchedRows).toBe(0);
      expect(groups.get("tickets")!.matchedRows).toBe(groups.get("tickets")!.childRows);
      expect(candidate.reason).toContain("only where projects.source is");
      // A conditional key is a question before the draft, never a settled join.
      expect(
        settledJoins({ ...schema, joinCandidates: report }, ["responses", "subscribers"]),
      ).not.toContainEqual(expect.objectContaining({ id: candidate.id }));
    } finally {
      db.done();
    }
  }, 60_000);

  it("pairs an order ref with a table in another allowed database", async () => {
    const schema: DiscoveredSchema = {
      database: "hq_feedback",
      databases: ["hq_feedback", "hq_retail"],
      truncated: false,
      tables: [
        table(
          "responses",
          [column("response_id"), column("order_ref", "Nullable(String)")],
          20_000,
        ),
        table(
          "hq_retail.orders",
          [column("order_id", "String"), column("store_id", "UInt16")],
          29_407,
          { database: "hq_retail", sortingKey: "store_id, placed_at, order_id" },
        ),
      ],
    };
    const db = clickhouse(
      `
CREATE DATABASE hq_retail;
CREATE TABLE hq_retail.orders (order_id String, store_id UInt16, placed_at DateTime64(3, 'UTC')) ENGINE = MergeTree ORDER BY (store_id, placed_at, order_id);
INSERT INTO hq_retail.orders SELECT concat('NYC-', leftPad(hex(number), 7, '0')), number % 13, toDateTime64('2025-10-01 00:00:00', 3, 'UTC') + toIntervalSecond(number) FROM numbers(29407);
CREATE TABLE responses (response_id UInt64, order_ref Nullable(String)) ENGINE = MergeTree ORDER BY response_id;
INSERT INTO responses SELECT number, if(number % 7 = 0, concat('NYC-', leftPad(hex(number % 29407), 7, '0')), NULL) FROM numbers(20000);
`.replace(/^/, "CREATE DATABASE IF NOT EXISTS hq_feedback; USE hq_feedback;"),
      "hq_feedback",
    );
    try {
      const report = await checkJoinCandidates(schema, ["responses", "hq_retail.orders"], db.query);
      const candidate = find(report.candidates, "responses.order_ref", "hq_retail.orders.order_id");
      expect(candidate).toMatchObject({
        sources: ["key"],
        outcome: "proposed",
        containment: 1,
        parentUniqueness: 1,
      });
      expect(candidate!.proof!.sql).toContain("FROM `hq_retail`.`orders`");
      expect(candidate!.proof!.sql).toContain("FROM `responses`");
    } finally {
      db.done();
    }
  }, 60_000);

  it("gives check_join the decoy guard: dense integer ranges need a name or attribute signal", async () => {
    const schema: DiscoveredSchema = {
      database: "default",
      truncated: false,
      tables: [
        table("orders", [column("order_id"), column("line_no"), column("customer_id")], 5_000),
        table("products", [column("line_no")], 1_000),
        table("customers", [column("customer_id")], 1_000),
      ],
    };
    const db = clickhouse(`
CREATE TABLE orders (order_id UInt64, line_no UInt64, customer_id UInt64) ENGINE = MergeTree ORDER BY order_id;
INSERT INTO orders SELECT number, 1 + number % 1000, 1 + number % 1000 FROM numbers(5000);
CREATE TABLE products (line_no UInt64) ENGINE = MergeTree ORDER BY line_no;
INSERT INTO products SELECT 1 + number FROM numbers(1000);
CREATE TABLE customers (customer_id UInt64) ENGINE = MergeTree ORDER BY customer_id;
INSERT INTO customers SELECT 1 + number FROM numbers(1000);
`);
    try {
      const decoy = await checkJoin(
        schema,
        {
          child: { table: "orders", column: "line_no" },
          parent: { table: "products", column: "line_no" },
        },
        db.query,
      );
      expect(decoy).toMatchObject({
        status: "measured",
        unique: true,
        containment: 1,
        denseIntegerRange: true,
        decoyRisk: true,
      });
      expect(joinProblem(decoy)).toContain("may be a coincidence");

      const named = await checkJoin(
        schema,
        {
          child: { table: "orders", column: "customer_id" },
          parent: { table: "customers", column: "customer_id" },
        },
        db.query,
      );
      // An entity-named key is its own signal: no range or attribute work is done for it.
      expect(named).toMatchObject({ status: "measured", unique: true, containment: 1 });
      expect(named.decoyRisk).toBeUndefined();
      expect(joinProblem(named)).toBeNull();
    } finally {
      db.done();
    }
  }, 60_000);
});

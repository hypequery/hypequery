import { describe, expect, it, vi, beforeEach } from "vitest";
import type { DiscoveredSchema } from "./introspection";
import type { ClickHouseQuery } from "./clickhouse-query";
const queryClickHouse = vi.fn<ClickHouseQuery>();
import {
  analyseQueryHistoryRows,
  historySampleSql,
  historySchemaFingerprint,
  inspectQueryHistory,
  queryHistoryContext,
} from "./query-history";
import { schemaForAssistant } from "./sample-policy";
const schema: DiscoveredSchema = {
  database: "analytics",
  truncated: false,
  tables: ["orders", "customers"].map((name) => ({
    name,
    supported: true,
    comment: "",
    columns: ["id", "customer_id", "amount", "status", "email"].map((name) => ({
      name,
      type: "String",
      supported: true,
      comment: "",
    })),
  })),
};
const consent = {
  enabled: true,
  revision: 1,
  connectionFingerprint: "source",
  serviceAccounts: [] as string[],
};
const now = Date.parse("2026-10-24T12:00:00Z");
const row = (query: string, actor = "a", observed_at = "2026-10-23 12:00:00", is_service = 0) => ({
  query,
  actor_hash: actor.repeat(64),
  observed_at,
  is_service,
});
const credentials = {
  host: "https://example.com",
  database: "analytics",
  username: "reader",
  password: "never-output",
};
beforeEach(() => vi.resetAllMocks());
describe("bounded query history", () => {
  it("counts distinct accounts across shapes, classifies only declared technical accounts and strips every literal", () => {
    const report = analyseQueryHistoryRows(
      schema,
      { ...consent, serviceAccounts: ["etl"] },
      [
        row("SELECT sum(amount) FROM orders WHERE status = 'paid'", "a", undefined, 1),
        row("SELECT sum(amount) FROM orders WHERE status = 'draft'", "b"),
        row("SELECT id FROM orders", "a"),
      ],
      now,
    );
    expect(report.scope).toMatchObject({ inspected: 3, kept: 3, dropped: 0 });
    expect(report.patterns).toHaveLength(2);
    expect(report.usage[0]).toMatchObject({
      table: "orders",
      executions: 3,
      distinctUsers: 2,
      serviceExecutions: 1,
      otherExecutions: 2,
    });
    expect(report.patterns[0]?.aggregates).toEqual(["SUM(orders.amount)"]);
    const output = JSON.stringify(report);
    for (const secret of ["paid", "draft'", "aaaaaaaa", "bbbbbbbb", "etl"])
      expect(output).not.toContain(secret);
  });
  it("records only explicit known-key joins and keeps them unverified", () => {
    const report = analyseQueryHistoryRows(
      schema,
      consent,
      [row("SELECT o.id FROM orders AS o JOIN customers AS c ON o.customer_id = c.id")],
      now,
    );
    expect(report.patterns[0]?.joins).toEqual([
      { left: "orders.customer_id", right: "customers.id" },
    ]);
    expect(queryHistoryContext(report, schema)).toMatchObject({
      evidence: "observed, not verified",
    });
    expect(JSON.stringify(queryHistoryContext(report, schema))).not.toContain("SELECT");
  });

  it("records no join from part of a composite join condition", () => {
    const report = analyseQueryHistoryRows(
      schema,
      consent,
      [
        row(
          "SELECT o.id FROM orders AS o JOIN customers AS c ON o.customer_id = c.id AND o.status = c.status",
        ),
        row(
          "SELECT o.id FROM orders AS o JOIN customers AS c ON o.customer_id = c.id OR o.email = c.email",
        ),
      ],
      now,
    );
    expect(report.patterns.flatMap((pattern) => pattern.joins)).toEqual([]);
  });
  it("drops personal, unknown and malformed log rows before any persistence", () => {
    const report = analyseQueryHistoryRows(
      schema,
      consent,
      [
        row("SELECT id FROM orders WHERE email = 'person@example.com'"),
        row("SELECT * FROM secret_table"),
        { ...row("SELECT id FROM orders"), actor_hash: "person@example.com" },
        row("SELECT id FROM orders", "a", "invalid"),
      ],
      now,
    );
    expect(report.scope).toMatchObject({ kept: 0, dropped: 4 });
    expect(report.coverage.retention).toBe("unknown");
    expect(JSON.stringify(report)).not.toContain("person@example.com");
  });
  it("reports conventions only across retained table queries, never claims values agree", () => {
    const report = analyseQueryHistoryRows(
      schema,
      consent,
      [
        row("SELECT id FROM orders WHERE status = 'paid'"),
        row("SELECT id FROM orders WHERE status = 'draft'"),
      ],
      now,
    );
    expect(report.conventions).toEqual([
      {
        table: "orders",
        filter: "orders.status = ?",
        executions: 2,
        inspectedExecutions: 2,
        fraction: 1,
      },
    ]);
    expect(
      analyseQueryHistoryRows(
        schema,
        consent,
        [row("SELECT id FROM orders WHERE status = 'paid' OR amount > 1")],
        now,
      ).conventions,
    ).toEqual([]);
    expect(
      analyseQueryHistoryRows(
        schema,
        consent,
        [row("SELECT id FROM orders WHERE 'status' = 'paid'")],
        now,
      ).conventions,
    ).toEqual([]);
  });
  it("keeps missing retention and account classifications unknown and rejects oversized response", () => {
    const report = analyseQueryHistoryRows(schema, consent, [row("SELECT id FROM orders")], now);
    expect(report.coverage.retention).toBe("unknown");
    expect(report.usage[0]?.serviceExecutions).toBeNull();
    expect(
      analyseQueryHistoryRows(
        schema,
        consent,
        Array.from({ length: 251 }, () => row("SELECT id FROM orders")),
        now,
      ).patterns,
    ).toEqual([]);
    expect(
      analyseQueryHistoryRows(
        schema,
        consent,
        Array.from({ length: 250 }, () => row("SELECT id FROM orders")),
        now,
      ).scope.truncated,
    ).toBe(true);
  });
  it("only establishes observed retention when an inspected event is old enough", () => {
    const report = analyseQueryHistoryRows(
      schema,
      consent,
      [row("SELECT id FROM orders", "a", "2026-10-04 12:00:00")],
      now,
    );
    expect(report.coverage.retention).toBe("at-least-14-days");
    expect(
      analyseQueryHistoryRows(
        schema,
        consent,
        [row("SELECT id FROM orders", "a", "2026-10-24 12:01:00")],
        now,
      ).coverage.observedDays,
    ).toBe(0);
  });
  it.each(["all", "detected", "none"] as const)(
    "always removes history from schema provider payloads under %s",
    (mode) => {
      const report = analyseQueryHistoryRows(schema, consent, [row("SELECT id FROM orders")], now);
      expect(
        schemaForAssistant({ ...schema, queryHistory: report }, { mode, overrides: [] }),
      ).not.toHaveProperty("queryHistory");
    },
  );
  it("invalidates context after schema changes but ignores ordering of JSON keys", () => {
    const report = analyseQueryHistoryRows(schema, consent, [row("SELECT id FROM orders")], now);
    expect(historySchemaFingerprint({ ...schema, tables: [...schema.tables].reverse() })).toBe(
      report.schemaFingerprint,
    );
    expect(queryHistoryContext(report, { ...schema, database: "other" })).toBeNull();
  });
  it("generates only bounded server SQL and refuses account-name SQL injection", () => {
    expect(historySampleSql(["etl"])).toContain("user IN ('etl')");
    expect(historySampleSql([])).toContain("LIMIT 250 FORMAT JSONEachRow");
    expect(() => historySampleSql(["etl' OR 1=1"])).toThrow();
  });
  it("does no network work without consent and skips restrictive readonly profiles", async () => {
    await inspectQueryHistory(credentials, queryClickHouse, schema, { ...consent, enabled: false });
    expect(queryClickHouse).not.toHaveBeenCalled();
    vi.mocked(queryClickHouse).mockResolvedValueOnce(
      "1\t1\t1\t2\tthrow\t2\t1000000\t250\t524288\tthrow\n",
    );
    const result = await inspectQueryHistory(credentials, queryClickHouse, schema, consent);
    expect(result.status).toBe("skipped");
    expect(queryClickHouse).toHaveBeenCalledTimes(1);
  });
  it("fails closed on query errors without echoing sensitive error text", async () => {
    vi.mocked(queryClickHouse).mockRejectedValueOnce(
      new Error("person@example.com SELECT private"),
    );
    const result = await inspectQueryHistory(credentials, queryClickHouse, schema, consent);
    expect(result.status).toBe("skipped");
    expect(JSON.stringify(result)).not.toContain("person@example.com");
  });
});

it("reads with shared deadlines and throw-on-overflow caps; malformed log bodies cannot persist", async () => {
  // The fixture rows are dated relative to `now`; pin the clock so the 30-day window never ages them out.
  vi.useFakeTimers({ toFake: ["Date"], now });
  try {
    vi.mocked(queryClickHouse)
      .mockResolvedValueOnce("2\t1\t1\t2\tthrow\t2\t1000000\t250\t524288\tthrow\n")
      .mockResolvedValueOnce(JSON.stringify(row("SELECT id FROM orders")));
    const report = await inspectQueryHistory(credentials, queryClickHouse, schema, consent);
    expect(report.status).toBe("observed");
    expect(vi.mocked(queryClickHouse).mock.calls[1]?.[2]).toMatchObject({
      maxBytes: 524288,
      timeoutMs: 2500,
      settings: {
        readonly: 2,
        max_rows_to_read: 500000,
        result_overflow_mode: "throw",
        read_overflow_mode: "throw",
        sort_overflow_mode: "throw",
      },
    });
    const deadline = vi.mocked(queryClickHouse).mock.calls[1]?.[2]?.deadlineMs;
    expect(deadline).toBeGreaterThan(Date.now());
    vi.mocked(queryClickHouse)
      .mockResolvedValueOnce("2\t1\t1\t2\tthrow\t2\t1000000\t250\t524288\tthrow\n")
      .mockResolvedValueOnce("malformed SQL person@example.com");
    expect(
      (await inspectQueryHistory(credentials, queryClickHouse, schema, consent)).patterns,
    ).toEqual([]);
  } finally {
    vi.useRealTimers();
  }
});

it("keeps COUNT(*) usage without treating nested or cross-database sources as current-schema evidence", () => {
  expect(
    analyseQueryHistoryRows(schema, consent, [row("SELECT count(*) FROM orders")], now).patterns[0]
      ?.aggregates,
  ).toEqual(["COUNT(*)"]);
  for (const sql of ["SELECT id FROM customers.orders", "SELECT id FROM (SELECT id FROM orders)"])
    expect(analyseQueryHistoryRows(schema, consent, [row(sql)], now).scope.kept).toBe(0);
  expect(
    analyseQueryHistoryRows(
      schema,
      consent,
      [row("SELECT id FROM orders", "a", "2026-02-31 12:00:00")],
      now,
    ).scope.kept,
  ).toBe(0);
});

it("counts qualified queries against a second allowed database, keyed as discovery keys them", () => {
  const two: DiscoveredSchema = {
    database: "hq_feedback",
    databases: ["hq_feedback", "hq_retail"],
    truncated: false,
    tables: [
      { name: "responses", cols: ["response_id", "order_ref", "score"] },
      { name: "hq_retail.orders", database: "hq_retail", cols: ["order_ref", "amount"] },
    ].map(({ cols, ...table }) => ({
      ...table,
      supported: true,
      comment: "",
      columns: cols.map((name) => ({ name, type: "String", supported: true, comment: "" })),
    })),
  };
  const report = analyseQueryHistoryRows(
    two,
    consent,
    [
      row(
        "SELECT avg(r.score) FROM responses AS r JOIN hq_retail.orders AS o ON r.order_ref = o.order_ref",
      ),
      row("SELECT sum(amount) FROM hq_retail.orders WHERE order_ref = 'A1'", "b"),
      row("SELECT sum(amount) FROM other_db.orders", "c"),
    ],
    now,
  );
  expect(report.scope.kept).toBe(2);
  expect(report.patterns.flatMap((pattern) => pattern.joins)).toEqual([
    { left: "responses.order_ref", right: "hq_retail.orders.order_ref" },
  ]);
  expect(report.usage.map((item) => item.table).sort()).toEqual(["hq_retail.orders", "responses"]);
  expect(report.patterns.flatMap((pattern) => pattern.filters)).toEqual([
    "hq_retail.orders.order_ref = ?",
  ]);
  expect(historySampleSql([], true)).toContain("hasAny(databases, {dbs:Array(String)})");
  expect(historySampleSql([])).toContain("has(databases, currentDatabase())");
});

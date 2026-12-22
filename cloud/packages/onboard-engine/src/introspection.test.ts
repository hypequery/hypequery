import { schemaForAssistant } from "./sample-policy";
import type { ProtocolDeploymentContract } from "@hypequery/protocol";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { queryClickHouse } = vi.hoisted(() => ({ queryClickHouse: vi.fn() }));

import { ACCESS_PROFILE_QUERY } from "./access-profile";
import {
  columnStatsSql,
  discoverSchema,
  measureProbeSql,
  probeMeasures,
  protocolTypeOf,
  STATS_LIMITS,
} from "./introspection";
import { ClickHouseConnectionError } from "./clickhouse-query";

const creds = {
  host: "https://ch.example.com:8443",
  database: "analytics",
  username: "reader",
  password: "secret",
};

const profile = (readonly: number) =>
  `${readonly}\t1\t1\t25\tthrow\t8\t4294967296\t20000\t67108864\tthrow\n`;

const rows = (items: object[]) => items.map((item) => JSON.stringify(item)).join("\n") + "\n";

beforeEach(() => {
  queryClickHouse.mockReset().mockResolvedValue("");
});

describe("protocolTypeOf", () => {
  it.each([
    ["UInt64", "number"],
    ["Nullable(Decimal(18, 2))", "number"],
    ["Float64", "number"],
    ["LowCardinality(Nullable(String))", "string"],
    ["FixedString(3)", "string"],
    ["Enum8('a' = 1)", "string"],
    ["UUID", "string"],
    ["IPv4", "string"],
    ["DateTime64(3, 'UTC')", "timestamp"],
    ["Date32", "timestamp"],
    ["Bool", "boolean"],
    ["Array(String)", null],
    ["Map(String, UInt8)", null],
    ["Tuple(a UInt8)", null],
  ])("%s -> %s", (type, expected) => {
    expect(protocolTypeOf(type)).toBe(expected);
  });
});

describe("discoverSchema", () => {
  it("lists only the connection's database and flags unsafe names", async () => {
    queryClickHouse
      .mockResolvedValueOnce(profile(1))
      .mockResolvedValueOnce(
        rows([
          { name: "orders", comment: "All orders" },
          { name: "bad table", comment: "" },
        ]),
      )
      .mockResolvedValueOnce(
        rows([
          { table: "orders", name: "amount", type: "Decimal(18, 2)", comment: "Paid" },
          { table: "orders", name: "tags", type: "Array(String)", comment: "" },
          { table: "orders", name: "x`; DROP", type: "String", comment: "" },
          { table: "bad table", name: "id", type: "UInt64", comment: "" },
        ]),
      );

    const schema = await discoverSchema(creds, queryClickHouse);

    expect(queryClickHouse.mock.calls[0]![1]).toBe(ACCESS_PROFILE_QUERY);
    expect(queryClickHouse.mock.calls[1]![2].settings).toBeUndefined();
    // Discovery queries; later stats queries name only already-listed tables.
    for (const [, sql] of queryClickHouse.mock.calls.slice(1, 3)) {
      expect(sql).toContain("database = currentDatabase()");
      expect(sql).not.toContain("analytics");
    }
    expect(schema).toEqual({
      database: "analytics",
      truncated: false,
      tables: [
        {
          name: "orders",
          comment: "All orders",
          supported: true,
          columns: [
            { name: "amount", type: "Decimal(18, 2)", comment: "Paid", supported: true },
            { name: "tags", type: "Array(String)", comment: "", supported: false },
            { name: "x`; DROP", type: "String", comment: "", supported: false },
          ],
        },
        {
          name: "bad table",
          comment: "",
          supported: false,
          columns: [{ name: "id", type: "UInt64", comment: "", supported: true }],
        },
      ],
    });
  });

  it("discovers several databases by query parameter, keying other databases' tables as db.table", async () => {
    queryClickHouse
      .mockResolvedValueOnce(profile(1))
      .mockResolvedValueOnce(
        rows([
          { database: "hq_feedback", name: "responses", comment: "" },
          { database: "hq_retail", name: "orders", comment: "" },
          {
            database: "hq_retail",
            name: "orders_daily_mv",
            comment: "",
            engine: "MaterializedView",
            view_target: "hq_retail.orders_daily",
          },
          { database: "hq_retail", name: "orders_daily", comment: "" },
          { database: "hq_retail", name: "bad.name", comment: "" },
        ]),
      )
      .mockResolvedValueOnce(
        rows([
          {
            database: "hq_feedback",
            table: "responses",
            name: "order_ref",
            type: "String",
            comment: "",
          },
          {
            database: "hq_retail",
            table: "orders",
            name: "order_ref",
            type: "String",
            comment: "",
          },
        ]),
      )
      .mockResolvedValueOnce(
        rows([
          {
            database: "hq_retail",
            table: "orders",
            last_modified: "2026-11-01 10:00:00",
            recent_partition_id: "202611",
          },
        ]),
      );

    const schema = await discoverSchema(
      {
        ...creds,
        database: "hq_feedback",
        databases: ["hq_feedback", "hq_retail", "system"],
      },
      queryClickHouse,
    );

    for (const [, sql, options] of queryClickHouse.mock.calls.slice(1, 4)) {
      expect(sql).toContain("database IN {dbs:Array(String)}");
      expect(sql).not.toContain("hq_retail");
      expect(options.params).toEqual({ dbs: "['hq_feedback','hq_retail']" });
    }
    expect(schema.databases).toEqual(["hq_feedback", "hq_retail"]);
    expect(schema.tables.map((table) => [table.name, table.database, table.supported])).toEqual([
      ["responses", undefined, true],
      ["hq_retail.orders", "hq_retail", true],
      ["hq_retail.orders_daily_mv", "hq_retail", true],
      ["hq_retail.orders_daily", "hq_retail", true],
      ["hq_retail.bad.name", "hq_retail", false],
    ]);
    expect(schema.tables[1]).toMatchObject({
      columns: [{ name: "order_ref" }],
      recentPartitionId: "202611",
      lastPartModifiedAt: "2026-11-01T10:00:00Z",
    });
    expect(schema.tables[2]!.engineMetadata?.target).toBe("hq_retail.orders_daily");
  });

  it("discovers engine rules, keys, size, TTL and optional UTC part timestamps", async () => {
    queryClickHouse
      .mockResolvedValueOnce(profile(2))
      .mockResolvedValueOnce(
        rows([
          {
            name: "subscriptions",
            comment: "",
            total_rows: "42",
            total_bytes: "8192",
            engine: "SharedReplacingMergeTree",
            engine_full:
              "SharedReplacingMergeTree('/private/path', 'replica', version, is_deleted) PARTITION BY toYYYYMM(at) ORDER BY (tenant_id, id) TTL at + INTERVAL 30 DAY SETTINGS index_granularity = 8192",
            sorting_key: "tenant_id, id",
            primary_key: "tenant_id",
            partition_key: "toYYYYMM(at)",
            sampling_key: "",
          },
          {
            name: "remote",
            comment: "",
            total_rows: null,
            total_bytes: null,
            engine: "PostgreSQL",
            engine_full: "PostgreSQL('host', 'db', 'table', 'user', 'private-password')",
          },
        ]),
      )
      .mockResolvedValueOnce("")
      .mockResolvedValueOnce(
        rows([
          {
            table: "subscriptions",
            last_modified: "2026-10-23 08:22:31",
            recent_partition_id: "202610",
          },
        ]),
      );
    const schema = await discoverSchema(creds, queryClickHouse);
    expect(schema.tables[0]).toMatchObject({
      engine: "SharedReplacingMergeTree",
      engineMetadata: {
        family: "ReplacingMergeTree",
        versionColumn: "version",
        deletedColumn: "is_deleted",
      },
      sortingKey: "tenant_id, id",
      primaryKey: "tenant_id",
      partitionKey: "toYYYYMM(at)",
      rows: 42,
      bytes: 8192,
      ttl: "at + INTERVAL 30 DAY",
      lastPartModifiedAt: "2026-10-23T08:22:31Z",
      recentPartitionId: "202610",
    });
    expect(schema.tables[0]).not.toHaveProperty("samplingKey");
    expect(schema.tables[1]).not.toHaveProperty("bytes");
    expect(JSON.stringify(schema)).not.toContain("private-password");
    expect(JSON.stringify(schema)).not.toContain("/private/path");
    expect(queryClickHouse.mock.calls[3]![1]).toContain("database = currentDatabase() AND active");
    expect(queryClickHouse.mock.calls[3]![1]).toContain("LIMIT 300");
  });

  it("records where a materialized view writes, only for a table in this database", async () => {
    const view = (name: string, view_target: string) => ({
      name,
      comment: "",
      engine: "MaterializedView",
      engine_full: "",
      view_target,
    });
    queryClickHouse
      .mockResolvedValueOnce(profile(2))
      .mockResolvedValueOnce(
        rows([
          view("dau_mv", `${creds.database}.daily_active_users`),
          view("quoted_mv", "`daily_active_users`"),
          view("elsewhere_mv", "other.daily_active_users"),
          view("inner_mv", ""),
        ]),
      );
    const schema = await discoverSchema(creds, queryClickHouse);
    expect(schema.tables.map((table) => table.engineMetadata?.target)).toEqual([
      "daily_active_users",
      "daily_active_users",
      undefined,
      undefined,
    ]);
    expect(queryClickHouse.mock.calls[1]![1]).toContain("AS view_target");
  });
  it("parses a simple view's SELECT on the server and sends only its source name onward", async () => {
    queryClickHouse.mockResolvedValueOnce(profile(2)).mockResolvedValueOnce(
      rows([
        {
          name: "dau_mv",
          comment: "",
          engine: "MaterializedView",
          engine_full: "",
          view_target: `${creds.database}.daily_active_users`,
          view_select: `SELECT toDate(event_time) AS day, uniqState(user_id) AS users FROM ${creds.database}.events WHERE kind != 'internal-secret' GROUP BY day`,
        },
      ]),
    );
    const schema = await discoverSchema(creds, queryClickHouse);
    expect(schema.tables[0]?.engineMetadata?.source).toBe("events");
    expect(schema.tables[0]?.viewDefinition?.states).toEqual([
      { column: "users", fn: "uniq", argument: "user_id" },
    ]);
    expect(queryClickHouse.mock.calls[1]![1]).toContain("AS view_select");
    const sent = JSON.stringify(schemaForAssistant(schema));
    expect(sent).toContain('"source":"events"');
    expect(sent).not.toContain("internal-secret");
    expect(sent).not.toContain("viewDefinition");
  });
  it("keeps discovery usable without permission to read parts", async () => {
    queryClickHouse
      .mockResolvedValueOnce(profile(1))
      .mockResolvedValueOnce(
        rows([
          {
            name: "orders",
            comment: "",
            engine: "MergeTree",
            engine_full: "MergeTree ORDER BY id",
          },
        ]),
      )
      .mockResolvedValueOnce("")
      .mockRejectedValueOnce(new Error("ACCESS_DENIED"));
    const schema = await discoverSchema(creds, queryClickHouse);
    expect(schema.tables[0]).toMatchObject({ name: "orders", engine: "MergeTree" });
    expect(schema.tables[0]).not.toHaveProperty("lastPartModifiedAt");
  });

  it("drops unsafe sizes and does not parse truncated definitions", async () => {
    queryClickHouse
      .mockResolvedValueOnce(profile(1))
      .mockResolvedValueOnce(
        rows([
          {
            name: "orders",
            comment: "",
            engine: "ReplacingMergeTree",
            engine_full: "ReplacingMergeTree(ver) " + "x".repeat(2000),
            total_bytes: "9007199254740992",
            total_rows: -1,
            sorting_key: "x".repeat(4000),
          },
        ]),
      )
      .mockResolvedValueOnce("")
      .mockResolvedValueOnce(rows([{ table: "orders", last_modified: "not a timestamp" }]));
    const schema = await discoverSchema(creds, queryClickHouse);
    expect(schema.tables[0]!.engineMetadata).toEqual({ family: "ReplacingMergeTree" });
    expect(schema.tables[0]!.sortingKey).toHaveLength(2000);
    expect(schema.tables[0]).not.toHaveProperty("bytes");
    expect(schema.tables[0]).not.toHaveProperty("rows");
    expect(schema.tables[0]).not.toHaveProperty("lastPartModifiedAt");
  });

  it("reports a body that is not JSON rows as a ClickHouse failure", async () => {
    queryClickHouse
      .mockResolvedValueOnce(profile(0))
      .mockResolvedValueOnce('{"name":"orders","comment":""}\nCode: 396. DB::Exception: Limit')
      .mockResolvedValueOnce("");

    await expect(discoverSchema(creds, queryClickHouse)).rejects.toBeInstanceOf(
      ClickHouseConnectionError,
    );
  });

  it("caps tables and reports truncation", async () => {
    queryClickHouse
      .mockResolvedValueOnce(profile(0))
      .mockResolvedValueOnce(
        rows(Array.from({ length: 301 }, (_, i) => ({ name: `t${i}`, comment: "" }))),
      )
      .mockResolvedValueOnce("");

    const schema = await discoverSchema(creds, queryClickHouse);
    expect(schema.tables).toHaveLength(300);
    expect(schema.truncated).toBe(true);
    expect(queryClickHouse.mock.calls[1]![2].settings).toMatchObject({
      readonly: "2",
      cancel_http_readonly_queries_on_client_close: 1,
      max_execution_time: 10,
    });
  });

  it("caps comments, types and the serialized schema size", async () => {
    const long = "x".repeat(2_000);
    queryClickHouse
      .mockResolvedValueOnce(profile(0))
      .mockResolvedValueOnce(
        rows(Array.from({ length: 300 }, (_, i) => ({ name: `t${i}`, comment: long }))),
      )
      .mockResolvedValueOnce(
        rows(
          Array.from({ length: 1_200 }, (_, i) => ({
            table: `t${i % 300}`,
            name: `c${i}`,
            type: `Enum8(${long})`,
            comment: long,
          })),
        ),
      );

    const schema = await discoverSchema(creds, queryClickHouse);
    const column = schema.tables[0]!.columns[0]!;
    expect(schema.tables[0]!.comment).toHaveLength(500);
    expect(column.comment).toHaveLength(500);
    expect(column.type).toHaveLength(200);
    expect(schema.truncated).toBe(true);
    expect(schema.tables.length).toBeLessThan(300);
    expect(JSON.stringify(schema).length).toBeLessThanOrEqual(200_100);
  });

  it("uses only a validated recent partition for partitioned column samples", () => {
    expect(columnStatsSql("orders", ["status"], "202610")).toContain(
      "WHERE _partition_id = '202610' LIMIT 10000",
    );
    expect(() => columnStatsSql("orders", ["status"], "x' OR 1")).toThrow(
      "Unsupported partition id",
    );
  });

  it("adds row counts and sampled stats from bounded read-only queries", async () => {
    queryClickHouse
      .mockResolvedValueOnce(profile(0))
      .mockResolvedValueOnce(
        rows([
          { name: "orders", comment: "", total_rows: "1200000" },
          { name: "events_view", comment: "", total_rows: null },
          { name: "bad table", comment: "", total_rows: "5" },
        ]),
      )
      .mockResolvedValueOnce(
        rows([
          { table: "orders", name: "status", type: "String", comment: "" },
          { table: "orders", name: "customer_email", type: "String", comment: "" },
          { table: "orders", name: "tags", type: "Array(String)", comment: "" },
          { table: "events_view", name: "kind", type: "String", comment: "" },
          { table: "bad table", name: "id", type: "UInt64", comment: "" },
        ]),
      )
      .mockImplementation(async (_creds, sql: string) =>
        sql.includes("FROM `orders`")
          ? rows([
              {
                sampled: "10000",
                d0: "4",
                s0: ["paid", "refunded", ".".repeat(80) + "alice@example.com"],
                d1: "9980",
              },
            ])
          : Promise.reject(new Error("view cannot be sampled")),
      );

    const schema = await discoverSchema(creds, queryClickHouse);

    const [orders, view, bad] = schema.tables;
    expect(orders).toMatchObject({ rows: 1_200_000, sampledRows: 10_000 });
    expect(orders!.columns.map((column) => column.stats)).toEqual([
      {
        distinct: 4,
        samples: ["paid", "refunded", ".".repeat(40)],
        patterns: ["email"],
        sampleLengths: [4, 8, 97],
      },
      { distinct: 9980 },
      undefined,
    ]);
    // A view without a stored count, a failed sample and an unsafe table carry no stats.
    expect(view).not.toHaveProperty("rows");
    expect(view).not.toHaveProperty("sampledRows");
    expect(bad).toMatchObject({ rows: 5 });
    expect(bad!.columns[0]).not.toHaveProperty("stats");

    const stats = queryClickHouse.mock.calls.slice(4);
    expect(stats).toHaveLength(2);
    for (const [, sql, options] of stats) {
      expect(sql).not.toContain("bad table");
      expect(sql).toContain(`LIMIT ${STATS_LIMITS.sampleRows}`);
      expect(options).toMatchObject({
        timeoutMs: STATS_LIMITS.timeoutMs,
        maxBytes: STATS_LIMITS.maxBytes,
        settings: { readonly: "2", max_execution_time: 10 },
      });
    }
  });

  it("samples only supported columns within the budget for customer review", async () => {
    const sql = columnStatsSql("orders", ["status", "api_key"]);
    expect(sql).toBe(
      "SELECT count() AS sampled, uniq(`status`) AS d0, groupUniqArray(3)(substringUTF8(toString(`status`), 1, 400)) AS s0, uniq(`api_key`) AS d1, groupUniqArray(3)(substringUTF8(toString(`api_key`), 1, 400)) AS s1 FROM (SELECT `status`, `api_key` FROM `orders` LIMIT 10000) FORMAT JSONEachRow",
    );
    expect(() => columnStatsSql("orders", ["x`; DROP"])).toThrow();

    queryClickHouse
      .mockResolvedValueOnce(profile(0))
      .mockResolvedValueOnce(
        rows(Array.from({ length: 25 }, (_, i) => ({ name: `t${i}`, comment: "" }))),
      )
      .mockResolvedValueOnce(
        rows(
          Array.from({ length: 25 * 40 }, (_, i) => ({
            table: `t${i % 25}`,
            name: `c${i}`,
            type: "UInt8",
            comment: "",
          })),
        ),
      )
      .mockResolvedValue(rows([{ sampled: "1" }]));

    await discoverSchema(creds, queryClickHouse);
    const stats = queryClickHouse.mock.calls.slice(4);
    expect(stats).toHaveLength(STATS_LIMITS.tables);
    for (const [, query] of stats) {
      expect((query as string).match(/uniq\(/g)).toHaveLength(STATS_LIMITS.columnsPerTable);
    }
  });

  it("never lists a system database", async () => {
    const schema = await discoverSchema({ ...creds, database: "system" }, queryClickHouse);
    expect(schema.tables).toEqual([]);
    expect(queryClickHouse).not.toHaveBeenCalled();
  });
});

function contract(measures: object[], source = "orders"): ProtocolDeploymentContract {
  return {
    kind: "hypequery-deployment",
    version: 2,
    datasets: [
      {
        name: "orders",
        source,
        tenant: { kind: "not-required" },
        dimensions: [
          {
            name: "createdAt",
            type: "timestamp",
            source: { kind: "column", column: "created_at" },
            filterable: true,
            groupable: true,
          },
        ],
        measures,
        filters: [],
        relationships: [],
      },
    ],
  } as unknown as ProtocolDeploymentContract;
}

describe("probeMeasures", () => {
  it("reads the access profile first and sends no settings for readonly = 1", async () => {
    queryClickHouse.mockResolvedValueOnce(profile(1)).mockResolvedValue("");

    const result = await probeMeasures(
      creds,
      queryClickHouse,
      contract([
        { name: "revenue", aggregation: "sum", field: "amount", filters: [] },
        {
          name: "lastStatus",
          aggregation: "argMax",
          field: "status",
          argField: "createdAt",
          filters: [],
        },
        { name: "p95", aggregation: "percentile", field: "amount", level: 0.95, filters: [] },
      ]),
    );

    expect(queryClickHouse.mock.calls[0]![1]).toBe(ACCESS_PROFILE_QUERY);
    const probes = queryClickHouse.mock.calls.slice(1);
    expect(probes.map(([, sql]) => sql)).toEqual([
      "SELECT SUM(`amount`) FROM (SELECT `amount` FROM `orders` LIMIT 10000) FORMAT Null",
      "SELECT argMax(`status`, `created_at`) FROM (SELECT `status`, `created_at` FROM `orders` LIMIT 10000) FORMAT Null",
      "SELECT quantile(0.95)(`amount`) FROM (SELECT `amount` FROM `orders` LIMIT 10000) FORMAT Null",
    ]);
    expect(probes.every(([, , options]) => options.settings === undefined)).toBe(true);
    expect(result).toEqual([
      { dataset: "orders", measure: "revenue", status: "ok" },
      { dataset: "orders", measure: "lastStatus", status: "ok" },
      { dataset: "orders", measure: "p95", status: "ok" },
    ]);
  });

  it("skips measures past the probe cap without running them", async () => {
    queryClickHouse.mockResolvedValueOnce(profile(0)).mockResolvedValue("");

    const result = await probeMeasures(
      creds,
      queryClickHouse,
      contract(
        Array.from({ length: 51 }, (_, i) => ({
          name: `m${i}`,
          aggregation: "count",
          field: "id",
          filters: [],
        })),
      ),
    );

    expect(queryClickHouse).toHaveBeenCalledTimes(51);
    expect(result.filter((probe) => probe.status === "ok")).toHaveLength(50);
    expect(result[50]).toEqual({ dataset: "orders", measure: "m50", status: "skipped" });
  });

  it("probes base measures only, so derived ones neither run nor count toward the cap", async () => {
    queryClickHouse.mockResolvedValueOnce(profile(0)).mockResolvedValue("");

    const result = await probeMeasures(
      creds,
      queryClickHouse,
      contract([
        { kind: "derived", name: "ratio", uses: [], expression: {} },
        ...Array.from({ length: 50 }, (_, i) => ({
          name: `m${i}`,
          aggregation: "count",
          field: "id",
          filters: [],
        })),
      ]),
    );

    expect(result).toHaveLength(50);
    expect(result.every((probe) => probe.status === "ok")).toBe(true);
  });

  it("probes a filtered measure's aggregate, leaving the filter to gate 2", async () => {
    queryClickHouse.mockResolvedValueOnce(profile(1)).mockResolvedValue("");

    const filter = {
      kind: "comparison",
      operator: "eq",
      left: { kind: "reference", name: "status" },
      right: { kind: "literal", value: "paid" },
    };
    const result = await probeMeasures(
      creds,
      queryClickHouse,
      contract([{ name: "paid", aggregation: "sum", field: "amount", filters: [filter] }]),
    );

    expect(queryClickHouse.mock.calls[1]![1]).toBe(
      "SELECT SUM(`amount`) FROM (SELECT `amount` FROM `orders` LIMIT 10000) FORMAT Null",
    );
    expect(result[0]!.status).toBe("ok");
  });

  it("sends the read-only guard and a 10-second cap to users that accept settings", async () => {
    queryClickHouse.mockResolvedValueOnce(profile(2)).mockResolvedValue("");

    await probeMeasures(
      creds,
      queryClickHouse,
      contract([{ name: "orders", aggregation: "count", field: "id", filters: [] }]),
    );

    expect(queryClickHouse.mock.calls[1]![2].settings).toMatchObject({
      readonly: "2",
      cancel_http_readonly_queries_on_client_close: 1,
      max_execution_time: 10,
      timeout_overflow_mode: "throw",
    });
  });

  it("reports failures as error without running unsafe identifiers", async () => {
    queryClickHouse
      .mockResolvedValueOnce(profile(0))
      .mockRejectedValueOnce(new Error("Code: 47. Unknown identifier"));

    const result = await probeMeasures(
      creds,
      queryClickHouse,
      contract([
        { name: "broken", aggregation: "sum", field: "missing", filters: [] },
        { name: "evil", aggregation: "sum", field: "a`) FROM x; --", filters: [] },
      ]),
    );

    expect(result.map((probe) => probe.status)).toEqual(["error", "error"]);
    expect(queryClickHouse).toHaveBeenCalledTimes(2);
  });

  it("surfaces sanitized connection failures without exposing raw query exceptions", async () => {
    const safe = "Authentication failed. Check the username, password, and access grants.";
    queryClickHouse
      .mockResolvedValueOnce(profile(0))
      .mockRejectedValueOnce(new ClickHouseConnectionError(safe))
      .mockRejectedValueOnce(new Error("SELECT secret FROM private_table"));
    const result = await probeMeasures(
      creds,
      queryClickHouse,
      contract([
        { name: "revenue", aggregation: "sum", field: "amount", filters: [] },
        { name: "count", aggregation: "count", field: "id", filters: [] },
      ]),
    );
    expect(result[0]).toMatchObject({ status: "error", error: safe });
    expect(result[1]).toMatchObject({ status: "error" });
    expect(result[1]).not.toHaveProperty("error");
    expect(JSON.stringify(result)).not.toContain("private_table");
  });

  it("refuses an unsafe table name", async () => {
    queryClickHouse.mockResolvedValueOnce(profile(0));

    const result = await probeMeasures(
      creds,
      queryClickHouse,
      contract([{ name: "n", aggregation: "count", field: "id", filters: [] }], "orders; DROP"),
    );

    expect(result[0]!.status).toBe("error");
    expect(queryClickHouse).toHaveBeenCalledTimes(1);
  });
});

describe("measure probes for approximate distinct counts", () => {
  it("runs the aggregate Core compiles approxCountDistinct to", () => {
    const dataset = {
      name: "orders",
      source: "orders",
      dimensions: [],
    } as unknown as Parameters<typeof measureProbeSql>[0];
    const measure = {
      name: "customers",
      aggregation: "approxCountDistinct",
      approximate: true,
      field: "customer_id",
      filters: [],
    } as unknown as Parameters<typeof measureProbeSql>[1];
    expect(measureProbeSql(dataset, measure)).toBe(
      "SELECT uniq(`customer_id`) FROM (SELECT `customer_id` FROM `orders` LIMIT 10000) FORMAT Null",
    );
  });
});

describe("measure probes for merge measures", () => {
  it("finalizes the stored states with the measure's own merge function", () => {
    const dataset = {
      name: "dau",
      source: "daily_active_users",
      dimensions: [],
    } as unknown as Parameters<typeof measureProbeSql>[0];
    const measure = {
      name: "active_users",
      aggregation: "merge",
      stateFunction: "uniq",
      field: "users",
      filters: [],
    } as unknown as Parameters<typeof measureProbeSql>[1];
    expect(measureProbeSql(dataset, measure)).toBe(
      "SELECT uniqMerge(`users`) FROM (SELECT `users` FROM `daily_active_users` LIMIT 10000) FORMAT Null",
    );
    expect(() =>
      measureProbeSql(dataset, { ...measure, aggregation: "unknown" } as unknown as typeof measure),
    ).toThrow(/No probe/);
  });
});

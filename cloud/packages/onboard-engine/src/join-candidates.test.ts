import { describe, expect, it, vi } from "vitest";
import {
  checkJoinCandidates,
  JOIN_CANDIDATE_LIMITS,
  joinCandidateFingerprint,
  joinCandidates,
  joinCandidateSql,
} from "./join-candidates";
import { fillRecentPartitions, recentPartitionsSql } from "./join-check";
import type { DiscoveredSchema, DiscoveredTable } from "./introspection";
const table = (name: string, names: string[]): DiscoveredTable => ({
  name,
  supported: true,
  comment: "",
  engine: "MergeTree",
  columns: names.map((name) => ({ name, type: "UInt64", supported: true, comment: "" })),
});
const schema: DiscoveredSchema = {
  database: "db",
  truncated: false,
  tables: [table("orders", ["id", "customer_id"]), table("customers", ["id"])],
};
const valid = {
  child_rows: "80",
  child_keys: "40",
  parent_rows: "40",
  parent_keys: "40",
  matched_keys: "40",
  matched_rows: "80",
  child_span: "40",
  parent_span: "40",
  fanout_rows: "0",
  repeated_keys: "0",
};
const candidateOf = (report: Awaited<ReturnType<typeof checkJoinCandidates>>) =>
  report.candidates.find((item) => item.child.column === "customer_id")!;
const q = (row: Record<string, unknown>) => vi.fn().mockResolvedValue(JSON.stringify(row));
describe("join candidates are observations until explicit acceptance", () => {
  it("ranks exact entity-name matches, filters incompatible types and metadata-low cardinality, and trusts no unknown hint identifiers", () => {
    expect(joinCandidates(schema, ["orders", "customers"]).candidates[0]).toMatchObject({
      child: { column: "customer_id" },
      entityNameMatch: true,
      outcome: "skipped",
    });
    const changed: DiscoveredSchema = {
      ...schema,
      tables: schema.tables.map((t) => ({
        ...t,
        columns: t.columns.map((c) => ({ ...c, type: t.name === "orders" ? "Float64" : "UInt64" })),
      })),
    };
    expect(joinCandidates(changed, ["orders", "customers"]).candidates).toEqual([]);
    const unsafe = {
      child: { table: "orders", column: "id`; DROP" },
      parent: { table: "customers", column: "id" },
      source: "query-history" as const,
    };
    expect(
      joinCandidates(schema, ["orders", "customers"], [unsafe]).candidates.every(
        (c) => !c.sources.includes("query-history"),
      ),
    ).toBe(true);
    const low: DiscoveredSchema = {
      ...schema,
      tables: schema.tables.map((t) => ({
        ...t,
        columns: t.columns.map((c) => ({ ...c, stats: { distinct: 5 } })),
      })),
    };
    expect(joinCandidates(low, ["orders", "customers"]).candidates).toEqual([]);
  });
  it("measures a many-to-one candidate, reports orphan containment and never creates an accepted decision", async () => {
    const report = await checkJoinCandidates(
      schema,
      ["orders", "customers"],
      q({ ...valid, matched_keys: 30 }),
    );
    expect(candidateOf(report)).toMatchObject({
      outcome: "proposed",
      containment: 0.75,
      parentUniqueness: 1,
      cardinality: "N:1",
    });
    expect(candidateOf(report).decision).toBeUndefined();
    expect(candidateOf(report).reason).toContain("orphans");
  });
  it("rejects many-to-many and one-to-many directions even when key overlap is complete", async () => {
    for (const childRows of [40, 80]) {
      const report = await checkJoinCandidates(
        schema,
        ["orders", "customers"],
        q({
          ...valid,
          child_rows: childRows,
          matched_rows: childRows,
          parent_rows: 80,
          repeated_keys: 40,
          fanout_rows: 40,
        }),
      );
      expect(candidateOf(report).outcome).toBe("rejected");
      expect(candidateOf(report).cardinality).toBe(childRows === 40 ? "1:N" : "N:M");
    }
  });
  it("refuses dense ID-only decoys without a second signal and allows a validated observed prior", async () => {
    const dense = await checkJoinCandidates(schema, ["orders", "customers"], q(valid));
    expect(dense.candidates.find((item) => item.child.column === "id")).toMatchObject({
      outcome: "rejected",
      denseIntegerDecoy: true,
    });
    const observed = await checkJoinCandidates(schema, ["orders", "customers"], q(valid), [
      {
        child: { table: "orders", column: "id" },
        parent: { table: "customers", column: "id" },
        source: "query-history",
      },
    ]);
    expect(observed.candidates.find((item) => item.child.column === "id")).toMatchObject({
      outcome: "proposed",
      sources: ["query-history", "name"],
    });
  });
  it("leaves empty, low-cardinality, malformed and oversized proof unverified", async () => {
    for (const row of [
      { ...valid, child_rows: 0, child_keys: 0, matched_keys: 0 },
      { ...valid, child_rows: 5, child_keys: 5, matched_keys: 5 },
      { ...valid, child_rows: 10001 },
      { ...valid, matched_keys: 41 },
      { ...valid, parent_rows: "secret" },
    ])
      expect(
        candidateOf(await checkJoinCandidates(schema, ["orders", "customers"], q(row))).outcome,
      ).toBe("skipped");
  });
  it("does not execute metadata expressions or substitute oldest partitions when scope is unavailable", async () => {
    const changed: DiscoveredSchema = {
      ...schema,
      tables: [{ ...schema.tables[0]!, partitionKey: "toYYYYMM(at)" }, schema.tables[1]!],
    };
    const calls = q(valid);
    const report = await checkJoinCandidates(changed, ["orders", "customers"], calls);
    expect(candidateOf(report).outcome).toBe("skipped");
    const unsafe: DiscoveredSchema = {
      ...schema,
      tables: [{ ...schema.tables[0]!, engine: "DROP TABLE x" }, schema.tables[1]!],
    };
    expect(
      candidateOf(await checkJoinCandidates(unsafe, ["orders", "customers"], q(valid))).outcome,
    ).toBe("skipped");
  });
  it("looks up a recent partition missing from a saved schema, once, and samples it", async () => {
    // A schema saved before discovery recorded recentPartitionId.
    const saved: DiscoveredSchema = {
      ...schema,
      tables: [{ ...schema.tables[0]!, partitionKey: "toYYYYMM(at)" }, schema.tables[1]!],
    };
    const query = vi
      .fn()
      .mockResolvedValueOnce(
        `${JSON.stringify({ databases: ["db"], tables: ["orders"], partitions: ["202509"] })}\n`,
      )
      .mockResolvedValue(JSON.stringify(valid));
    const report = await checkJoinCandidates(saved, ["orders", "customers"], query);
    const sqls = query.mock.calls.map(([sql]) => String(sql));
    expect(sqls.filter((sql) => sql.includes("system.parts"))).toHaveLength(1);
    expect(sqls[0]).toContain("(database, table) IN (('db', 'orders'))");
    expect(sqls[0]).toContain("partition_rows >= 1000");
    // One row, however many tables: join probes run with max_result_rows = 1.
    expect(sqls[0]).toMatch(/^SELECT groupArray\(database\) AS databases, /);
    expect(sqls[1]).toContain("_partition_id = '202509'");
    expect(candidateOf(report).outcome).not.toBe("skipped");
    // The fingerprint is the saved schema's: filling a partition doesn't make the run stale.
    expect(report.fingerprint).toBe(joinCandidateFingerprint(saved));
  });
  it("keeps skipping when the partition lookup fails or returns an unsafe ID", async () => {
    const saved: DiscoveredSchema = {
      ...schema,
      tables: [{ ...schema.tables[0]!, partitionKey: "toYYYYMM(at)" }, schema.tables[1]!],
    };
    for (const lookup of [
      Promise.reject(new Error("Not enough privileges")),
      Promise.resolve(
        JSON.stringify({ databases: ["db"], tables: ["orders"], partitions: ["x' OR 1"] }),
      ),
      Promise.resolve(""),
    ]) {
      const query = vi.fn().mockReturnValueOnce(lookup).mockResolvedValue(JSON.stringify(valid));
      const report = await checkJoinCandidates(saved, ["orders", "customers"], query);
      expect(candidateOf(report)).toMatchObject({
        outcome: "skipped",
        reason: expect.stringContaining("partition metadata is unavailable"),
      });
    }
  });
  it("asks only about partitioned tables without a partition, qualifying other databases", async () => {
    const multi: DiscoveredSchema = {
      database: "db",
      databases: ["db", "hq_retail"],
      truncated: false,
      tables: [
        { ...table("orders", ["id"]), partitionKey: "toYYYYMM(at)" },
        { ...table("hq_retail.sales", ["id"]), database: "hq_retail", partitionKey: "d" },
        { ...table("events", ["id"]), partitionKey: "d", recentPartitionId: "202601" },
        table("customers", ["id"]),
      ],
    };
    const all = multi.tables.map((item) => item.name);
    expect(recentPartitionsSql(multi, all)).toContain(
      "(database, table) IN (('db', 'orders'), ('hq_retail', 'sales'))",
    );
    expect(recentPartitionsSql(multi, ["events", "customers"])).toBeUndefined();
    const query = vi.fn().mockResolvedValue(
      JSON.stringify({
        databases: ["db", "hq_retail"],
        tables: ["orders", "sales"],
        partitions: ["202509", "all"],
      }),
    );
    const filled = await fillRecentPartitions(multi, all, query);
    expect(filled.queried).toBe(true);
    expect(filled.schema.tables.map((item) => item.recentPartitionId)).toEqual([
      "202509",
      "all",
      "202601",
      undefined,
    ]);
    // The saved schema itself is untouched.
    expect(multi.tables[0]!.recentPartitionId).toBeUndefined();
    const none = vi.fn();
    expect(await fillRecentPartitions(multi, ["events"], none)).toEqual({
      schema: multi,
      queried: false,
    });
    expect(none).not.toHaveBeenCalled();
  });
  it("retains a hard shared deadline and per-query allowance", async () => {
    let now = 0;
    const query = vi.fn().mockImplementation(async () => {
      now += JOIN_CANDIDATE_LIMITS.deadlineMs;
      return JSON.stringify(valid);
    });
    const report = await checkJoinCandidates(schema, ["orders", "customers"], query, [], () => now);
    expect(query).toHaveBeenCalledTimes(1);
    expect(query.mock.calls[0]?.[1]).toBeLessThanOrEqual(JOIN_CANDIDATE_LIMITS.timeoutMs);
    expect(report.candidates.slice(1).every((item) => item.outcome === "skipped")).toBe(true);
  });
  it("puts a LIMIT barrier after FINAL before filtering a recent child partition, and never executes partition expressions", () => {
    const current: DiscoveredSchema = {
      ...schema,
      tables: [
        {
          ...schema.tables[0]!,
          engine: "ReplacingMergeTree",
          engineMetadata: { family: "ReplacingMergeTree", versionColumn: "id" },
          partitionKey: "toYYYYMM(at)",
          recentPartitionId: "202610",
        },
        schema.tables[1]!,
      ],
    };
    const candidate = joinCandidates(current, ["orders", "customers"]).candidates[0]!;
    const planned = joinCandidateSql(current, candidate);
    expect(planned.sql).toContain(
      `FINAL LIMIT ${JOIN_CANDIDATE_LIMITS.maxRowsRead + 1}) WHERE sample_partition = '202610'`,
    );
    expect(planned.sql).not.toContain("toYYYYMM");
    // The app reads this ReplacingMergeTree as current rows, so the join can be authored.
    expect(planned.requiresResolvedSource).toBe(false);
  });
});

describe("reference columns and read plans", () => {
  const text = (name: string, columns: string[], extra: Partial<DiscoveredTable> = {}) => ({
    ...table(name, []),
    columns: columns.map((column) => ({
      name: column,
      type: "String",
      supported: true,
      comment: "",
    })),
    ...extra,
  });
  const refs: DiscoveredSchema = {
    database: "hq_feedback",
    databases: ["hq_feedback", "hq_retail"],
    truncated: false,
    tables: [
      {
        ...text("responses", ["booking_ref", "order_ref", "country"]),
        // A sparse ref whose sampled rows held no value at all.
        columns: ["booking_ref", "order_ref", "country"].map((name) => ({
          name,
          type: "Nullable(String)",
          supported: true,
          comment: "",
          stats: { distinct: name === "country" ? 5 : 0 },
        })),
      },
      text("bookings", ["booking_ref", "flight_id"], { sortingKey: "flight_id, booking_ref" }),
      text("hq_retail.orders", ["order_id", "store_id"], {
        database: "hq_retail",
        sortingKey: "store_id, placed_at, order_id",
      }),
    ],
  };
  const pairs = (schema: DiscoveredSchema) =>
    joinCandidates(
      schema,
      schema.tables.map((item) => item.name),
    ).candidates.map(
      (item) =>
        `${item.child.table}.${item.child.column} → ${item.parent.table}.${item.parent.column} ${item.sources.join("+")}`,
    );
  it("tries a reference column against a same-named column anywhere in a multi-column key, and the entity's id in another database", () => {
    expect(pairs(refs)).toEqual(
      expect.arrayContaining([
        "responses.booking_ref → bookings.booking_ref name+key",
        "responses.order_ref → hq_retail.orders.order_id key",
      ]),
    );
    // Low sampled cardinality still rules out a descriptive column.
    expect(pairs(refs).some((pair) => pair.includes("country"))).toBe(false);
  });
  it("keeps single-database candidates and SQL unqualified", () => {
    const single: DiscoveredSchema = { ...schema, tables: schema.tables };
    const candidate = joinCandidates(single, ["orders", "customers"]).candidates[0]!;
    const planned = joinCandidateSql(single, candidate);
    expect(planned.sql).toContain("FROM `customers`");
    expect(planned.sql).not.toMatch(/`db`\./);
    const qualified = joinCandidates(refs, ["responses", "hq_retail.orders"]).candidates.find(
      (item) => item.parent.table === "hq_retail.orders",
    )!;
    expect(joinCandidateSql(refs, qualified).sql).toContain("FROM `hq_retail`.`orders`");
  });
  it("sizes each probe's read cap to stored row counts and refuses a plan over the ceiling", async () => {
    const sized: DiscoveredSchema = {
      ...schema,
      tables: [
        { ...schema.tables[0]!, rows: 50_000 },
        { ...schema.tables[1]!, rows: 2_000_000 },
      ],
    };
    const candidate = joinCandidates(sized, ["orders", "customers"]).candidates.find(
      (item) => item.child.column === "customer_id",
    )!;
    // The whole 50,000-row child (under the sample bound) and every parent row, +10% and two blocks.
    expect(joinCandidateSql(sized, candidate).limits.maxRowsRead).toBe(
      Math.ceil((50_000 + 2_000_000) * 1.1) + 131_072,
    );
    const huge: DiscoveredSchema = {
      ...schema,
      tables: [schema.tables[0]!, { ...schema.tables[1]!, rows: 9_000_000 }],
    };
    const query = q(valid);
    const report = await checkJoinCandidates(huge, ["orders", "customers"], query);
    expect(candidateOf(report)).toMatchObject({ outcome: "skipped" });
    expect(candidateOf(report).reason).toBe(
      `This check would read about 9,141,072 rows (customers has 9,000,000); a join check reads at most ${new Intl.NumberFormat("en-US").format(JOIN_CANDIDATE_LIMITS.maxRowsRead)}, so it wasn't run. No relationship was established.`,
    );
  });
});

describe("join suggestions people would make", () => {
  const typed = (
    name: string,
    columns: [string, string, number?][],
    extra: Partial<DiscoveredTable> = {},
  ): DiscoveredTable => ({
    name,
    supported: true,
    comment: "",
    engine: "MergeTree",
    columns: columns.map(([column, type, distinct]) => ({
      name: column,
      type,
      supported: true,
      comment: "",
      ...(distinct === undefined ? {} : { stats: { distinct } }),
    })),
    ...extra,
  });
  const pairs = (tables: DiscoveredTable[], hints: Parameters<typeof joinCandidates>[2] = []) =>
    joinCandidates(
      { database: "db", truncated: false, tables },
      tables.map((t) => t.name),
      hints,
    ).candidates.map(
      (c) => `${c.child.table}.${c.child.column} → ${c.parent.table}.${c.parent.column}`,
    );

  it("doesn't pair timestamps by name, but keeps dates and a hinted timestamp", () => {
    const comments = typed("comments", [
      ["submitted_at", "DateTime('UTC')"],
      ["day", "Date"],
    ]);
    const responses = typed("responses", [
      ["submitted_at", "DateTime64(3)"],
      ["day", "Date"],
    ]);
    expect(pairs([comments, responses])).toEqual(
      expect.not.arrayContaining([expect.stringContaining("submitted_at")]),
    );
    expect(pairs([comments, responses])).toEqual(
      expect.arrayContaining(["comments.day → responses.day"]),
    );
    expect(
      pairs(
        [comments, responses],
        [
          {
            child: { table: "comments", column: "submitted_at" },
            parent: { table: "responses", column: "submitted_at" },
            source: "declared",
          },
        ],
      ),
    ).toContain("comments.submitted_at → responses.submitted_at");
  });

  it("checks only the direction whose key names its parent", () => {
    const comments = typed("comments", [
      ["comment_id", "UInt64"],
      ["response_id", "UInt64"],
    ]);
    const responses = typed("responses", [["response_id", "UInt64"]]);
    const topics = typed("comment_topics", [["comment_id", "UInt64"]]);
    expect(pairs([comments, responses, topics]).sort()).toEqual([
      "comment_topics.comment_id → comments.comment_id",
      "comments.response_id → responses.response_id",
    ]);
  });

  it("reads a row sample by part offset, or by sorting key after FINAL", () => {
    const parent = typed("projects", [["project_id", "UInt32"]], { rows: 67 });
    const sqlOf = (child: DiscoveredTable) =>
      joinCandidateSql(
        { database: "db", truncated: false, tables: [child, parent] },
        {
          id: "x",
          child: { table: child.name, column: "project_id" },
          parent: { table: "projects", column: "project_id" },
          sources: ["name"],
          entityNameMatch: true,
          fingerprint: "",
          outcome: "skipped",
          reason: "",
        },
      ).sql;
    expect(sqlOf(typed("responses", [["project_id", "UInt32"]], { rows: 1_882_692 }))).toContain(
      "FROM `responses` WHERE cityHash64(_part, _part_offset) % 189 = 0 LIMIT 10000",
    );
    const versioned = typed(
      "comment_topics",
      [
        ["project_id", "UInt32"],
        ["topic_id", "UInt32"],
        ["version", "UInt64"],
      ],
      {
        rows: 2_210_201,
        engine: "SharedReplacingMergeTree",
        engineMetadata: { family: "ReplacingMergeTree", versionColumn: "version" },
        sortingKey: "project_id, topic_id",
      },
    );
    expect(sqlOf(versioned)).toContain(
      "FROM `comment_topics` FINAL LIMIT 5000001) WHERE cityHash64(`project_id`, `topic_id`) % 222 = 0 LIMIT 10000",
    );
  });

  it("doesn't pair fact tables on a shared sort-key column, nor a key with an unrelated leading column", () => {
    const comments = typed(
      "comments",
      [
        ["org_id", "UInt32", 2],
        ["response_id", "UInt64"],
      ],
      {
        sortingKey: "org_id, submitted_at",
      },
    );
    const responses = typed(
      "responses",
      [
        ["org_id", "UInt32", 2],
        ["response_id", "UInt64"],
      ],
      {
        sortingKey: "org_id, project_id",
      },
    );
    expect(pairs([comments, responses])).toEqual(["comments.response_id → responses.response_id"]);
  });

  it("keeps sort-key columns and a small table's unique key despite few sampled values", () => {
    // Sampled in key order: org_id looks like 2 values; organizations has 14 rows, all distinct.
    const responses = typed(
      "responses",
      [
        ["org_id", "UInt32", 2],
        ["score", "UInt8", 5],
      ],
      {
        sortingKey: "org_id, submitted_at",
      },
    );
    const organizations = typed("organizations", [["org_id", "UInt32", 14]], { rows: 14 });
    const scores = typed("scores", [["score", "UInt8", 5]], { rows: 400 });
    expect(pairs([responses, organizations, scores])).toEqual([
      "responses.org_id → organizations.org_id",
    ]);
  });

  it("proposes a parent_* hierarchy within one table, and the entity's leading sort key", () => {
    const organizations = typed("organizations", [
      ["org_id", "UInt32"],
      ["parent_org_id", "Nullable(UInt32)", 1],
    ]);
    const units = typed(
      "org_units",
      [
        ["unit_id", "UInt32"],
        ["valid_from", "Date"],
      ],
      {
        sortingKey: "unit_id, valid_from",
      },
    );
    const responses = typed("responses", [["org_unit_id", "Nullable(UInt32)", 0]]);
    expect(pairs([organizations, units, responses]).sort()).toEqual([
      "organizations.parent_org_id → organizations.org_id",
      "responses.org_unit_id → org_units.unit_id",
    ]);
  });

  it("lists one row per pair after the checks: the proposed direction, else the more unique parent", async () => {
    const headcount = typed("org_unit_headcount", [["unit_id", "UInt32"]]);
    const units = typed("org_units", [["unit_id", "UInt32"]]);
    const parentOf = (sql: string) =>
      /parent_keys AS \(.*?FROM \(SELECT `[^`]+` FROM `([^`]+)`/.exec(sql)?.[1];
    // org_units is 93% unique (versions); org_unit_headcount 4%: both directions repeat keys.
    const query = vi.fn(async (sql: string) =>
      JSON.stringify({
        ...valid,
        parent_rows: "45",
        parent_keys: parentOf(sql) === "org_units" ? "42" : "2",
        repeated_keys: "3",
      }),
    );
    const report = await checkJoinCandidates(
      { database: "db", truncated: false, tables: [headcount, units] },
      ["org_unit_headcount", "org_units"],
      query,
    );
    expect(query).toHaveBeenCalledTimes(2);
    expect(report.candidates.map((c) => `${c.child.table} → ${c.parent.table}`)).toEqual([
      "org_unit_headcount → org_units",
    ]);
  });

  it("samples a large child across the whole table when the read fits, else its recent partition", () => {
    const parent = typed("projects", [["project_id", "UInt32"]], { rows: 67 });
    const child = (rows: number) =>
      typed("responses", [["project_id", "UInt32"]], {
        rows,
        partitionKey: "toYYYYMM(submitted_at)",
        recentPartitionId: "202611",
      });
    const scopeOf = (rows: number) =>
      joinCandidateSql(
        { database: "db", truncated: false, tables: [child(rows), parent] },
        {
          id: "x",
          child: { table: "responses", column: "project_id" },
          parent: { table: "projects", column: "project_id" },
          sources: ["name"],
          entityNameMatch: true,
          fingerprint: "",
          outcome: "skipped",
          reason: "",
        },
      ).scope;
    expect(scopeOf(1_882_692)).toMatchObject({ kind: "row-sample", modulus: 189 });
    expect(scopeOf(9_000_000)).toMatchObject({ kind: "recent-partition", partitionId: "202611" });
    expect(scopeOf(5_000)).toMatchObject({ kind: "recent-partition" });
  });
});

import { describe, expect, it, vi } from "vitest";
import {
  DeploymentIntakeError,
  type DeploymentSubmissionStore,
  type VerifiedDeploymentSubmission,
} from "@hypequery/deployment";
import type { ProtocolDeploymentContractAnyVersion } from "@hypequery/protocol";
import { CONTRACT_V2_FIXTURE } from "@/lib/datasets/contract-versions.fixtures";
import {
  fieldSqlIssues,
  fieldSqlRefusal,
  rowEscapeOf,
  sqlCode,
  tenantSourceEscapeOf,
  withFieldSqlGuard,
} from "./field-sql-guard";

describe("field SQL can't read outside its row", () => {
  it("refuses the subqueries that read every tenant's rows", () => {
    // The three shapes the 2026-12-01 investigation reproduced through the executor.
    for (const sql of [
      "if(product IN (SELECT product FROM analytics.orders GROUP BY product HAVING sum(amount) > 1000), 'high','low')",
      "(SELECT sum(amount) FROM analytics.orders)",
      "toString((SELECT groupArray((tenant_id, amount)) FROM analytics.orders WHERE tenant_id != ''))",
      "if(x in (select 1), 1, 0)",
    ])
      expect(rowEscapeOf(sql)).toBe("runs a query of its own (SELECT)");
  });

  it("refuses membership in a table and lookups in other tables", () => {
    for (const sql of [
      "customer_id IN analytics.orders",
      "customer_id GLOBAL NOT IN orders",
      "customer_id IN `orders`",
    ])
      expect(rowEscapeOf(sql)).toBe("tests membership in a table (IN <table>)");
    expect(rowEscapeOf("dictGet('customers', 'plan', customer_id)")).toContain("dictGet");
    expect(rowEscapeOf("dictGetOrDefault('c', 'plan', id, 'none')")).toContain("dictGetOrDefault");
    expect(rowEscapeOf("joinGet('plans', 'name', plan_id)")).toContain("joinGet");
  });

  it("keeps expressions that read only their row", () => {
    for (const sql of [
      "tupleElement(meta, 'plan')",
      "if(amount > 0, 'positive', 'negative')",
      "multiIf(amount > 100, 'large', amount > 10, 'medium', 'small')",
      "toStartOfMonth(created_at)",
      "extract(YEAR FROM created_at)",
      "substring(name FROM 1 FOR 3)",
      "trim(BOTH ' ' FROM name)",
      "status IN ('paid', 'refunded')",
      "status NOT IN ['paid']",
      "arrayMap(x -> x * 2, amounts)",
      "has(tags, 'select')",
      "concat('SELECT ', name, ' FROM orders')",
      "`select` + 1",
      "coalesce(discount, 0) * amount",
    ])
      expect(rowEscapeOf(sql), sql).toBeNull();
  });

  it("reads keywords only where ClickHouse would, not in literals, quoted names or comments", () => {
    expect(sqlCode("concat('a''b', \"SELECT\") -- SELECT\n/* FROM */ + 1")).not.toMatch(
      /SELECT|FROM/,
    );
  });

  // ClickHouse reads a heredoc as a string and nests block comments: read them
  // any other way and a quote or comment marker hides a subquery it still runs.
  it("reads heredocs and nested comments as ClickHouse does, so neither hides a query", () => {
    expect(rowEscapeOf("concat($$'$$, toString((SELECT sum(amount) FROM orders)), $$'$$)")).toBe(
      "runs a query of its own (SELECT)",
    );
    expect(rowEscapeOf("concat($t$'$t$, toString((SELECT 1 FROM orders)), $t$'$t$)")).toBe(
      "runs a query of its own (SELECT)",
    );
    expect(rowEscapeOf("1 /* /* */ 'x */ + (SELECT sum(amount) FROM orders) -- '")).toBe(
      "runs a query of its own (SELECT)",
    );
    expect(sqlCode("concat($$SELECT$$, $q$it's FROM$q$) /* a /* SELECT */ b */ + 1")).not.toMatch(
      /SELECT|FROM/,
    );
  });

  it("refuses a tenant-scoped SQL source that computes a row from other tenants' rows", () => {
    const cases: Record<string, string> = {
      "SELECT tenant_id, amount, (SELECT sum(amount) FROM analytics.orders) AS all_total FROM analytics.orders":
        "nests a query",
      "SELECT tenant_id, amount, sum(amount) OVER () AS all_total FROM analytics.orders":
        "window function",
      "SELECT any(tenant_id) AS tenant_id, product, sum(amount) AS total FROM analytics.orders GROUP BY product":
        'groups rows without the tenant column "tenant_id"',
      "SELECT any(tenant_id) AS tenant_id, sum(amount) AS total FROM analytics.orders":
        "aggregates rows without grouping",
      "SELECT tenant_id, amount FROM analytics.orders WHERE customer_id IN analytics.vips":
        "membership in a table",
    };
    for (const [sql, reason] of Object.entries(cases))
      expect(tenantSourceEscapeOf(sql, "tenant_id"), sql).toContain(reason);
  });

  it("keeps a tenant-scoped SQL source whose rows each come from one tenant", () => {
    for (const sql of [
      "SELECT tenant_id, amount, created_at FROM analytics.orders WHERE status != 'test'",
      "SELECT tenant_id, 'order' AS kind, created_at FROM analytics.orders UNION ALL SELECT tenant_id, 'refund' AS kind, created_at FROM analytics.refunds",
      "SELECT tenant_id, product, sum(amount) AS total FROM analytics.orders GROUP BY tenant_id, product",
    ])
      expect(tenantSourceEscapeOf(sql, "tenant_id"), sql).toBeNull();
  });

  const dataset = CONTRACT_V2_FIXTURE.datasets[0]!;
  const contractWith = (patch: Record<string, unknown>): ProtocolDeploymentContractAnyVersion =>
    ({
      ...CONTRACT_V2_FIXTURE,
      datasets: [{ ...dataset, ...patch }],
    }) as unknown as ProtocolDeploymentContractAnyVersion;
  const sqlExpression = (sql: string) => ({
    kind: "sql-expression",
    dialect: "clickhouse",
    sql,
    output: { type: "string" },
    dependencies: ["orders.product"],
  });

  it("names each dimension, measure and source that reads outside its row", () => {
    const contract = contractWith({
      tenant: { kind: "required", field: "customerId" },
      source: {
        kind: "sql",
        dialect: "clickhouse",
        sql: "SELECT customer_id, amount, sum(amount) OVER () AS everyone FROM analytics.orders",
        alias: "orders",
        dependencies: ["analytics.orders"],
        columns: [],
      },
      dimensions: [
        ...dataset.dimensions,
        {
          name: "seller",
          type: "string",
          source: sqlExpression(
            "if(product IN (SELECT product FROM analytics.orders GROUP BY product HAVING sum(amount) > 1000), 'high', 'low')",
          ),
          filterable: true,
          groupable: true,
        },
        {
          name: "month",
          type: "string",
          source: sqlExpression("toString(toStartOfMonth(created_at))"),
          filterable: true,
          groupable: true,
        },
      ],
      measures: [
        ...dataset.measures,
        {
          name: "everyone",
          aggregation: "max",
          field: "amount",
          sql: sqlExpression("(SELECT sum(amount) FROM analytics.orders)"),
          filters: [],
        },
      ],
    });
    const issues = fieldSqlIssues(contract);
    expect(issues.map((issue) => issue.path)).toEqual([
      'dataset "orders", dimension "seller"',
      'dataset "orders", measure "everyone"',
      'dataset "orders", SQL source',
    ]);
    // The tenant field's column is what the source must keep.
    expect(issues[2]!.message).toContain("window function");
    expect(fieldSqlRefusal(issues)).toMatch(
      /^Field SQL can only read the row it's computed on.*dimension "seller": its SQL runs a query of its own/,
    );
    expect(fieldSqlIssues(CONTRACT_V2_FIXTURE)).toEqual([]);
  });

  it("checks a SQL source's grouping against the tenant field's column", () => {
    const source = (sql: string) => ({
      kind: "sql",
      dialect: "clickhouse",
      sql,
      alias: "orders",
      dependencies: ["analytics.orders"],
      columns: [],
    });
    const tenant = { kind: "required", field: "customerId" };
    expect(
      fieldSqlIssues(
        contractWith({
          tenant,
          source: source(
            "SELECT customer_id, product, sum(amount) AS amount FROM analytics.orders GROUP BY customer_id, product",
          ),
        }),
      ),
    ).toEqual([]);
    expect(
      fieldSqlIssues(
        contractWith({
          tenant: { kind: "not-required" },
          source: source(
            "SELECT product, sum(amount) AS amount FROM analytics.orders GROUP BY product",
          ),
        }),
      ),
    ).toEqual([]);
  });

  it("refuses at intake before anything is stored, with a 400 naming the field", async () => {
    const accept = vi.fn<DeploymentSubmissionStore<string>["accept"]>(async () => "accepted");
    const store = withFieldSqlGuard<string>({ accept });
    const submission = (contract: ProtocolDeploymentContractAnyVersion) =>
      ({ bundle: { contract } }) as unknown as VerifiedDeploymentSubmission<string>;
    const bad = contractWith({
      measures: [
        {
          name: "everyone",
          aggregation: "max",
          field: "amount",
          sql: sqlExpression("(SELECT sum(amount) FROM analytics.orders)"),
          filters: [],
        },
      ],
    });
    const refused = await Promise.resolve()
      .then(() => store.accept(submission(bad)))
      .catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(DeploymentIntakeError);
    expect((refused as DeploymentIntakeError).status).toBe(400);
    expect((refused as DeploymentIntakeError).expose).toBe(true);
    expect((refused as Error).message).toContain('measure "everyone"');
    expect(accept).not.toHaveBeenCalled();
    await expect(store.accept(submission(CONTRACT_V2_FIXTURE))).resolves.toBe("accepted");
    expect(accept).toHaveBeenCalledOnce();
  });
});

/**
 * Security assessment 2026-12. Field SQL is emitted verbatim inside the outer
 * read, and values are substituted for `?` placeholders before ClickHouse sees
 * the query. So a comment can cut off everything after the field, tenant
 * predicate included, and a `?` in the field takes the tenant's place in the
 * substitution. Both were reproduced in ClickHouse: the field below returned
 * every tenant's totals to a tenant-bound caller.
 */
describe("field SQL can't cut off or take over the rest of the query", () => {
  const TRUNCATING_FIELD =
    "status AS leak, sum(amount) AS revenue FROM analytics.orders WHERE ? != '' GROUP BY leak # ";

  it("refuses the field that commented out the tenant predicate", () => {
    expect(rowEscapeOf(TRUNCATING_FIELD)).not.toBeNull();
  });

  it.each([
    ["a # comment", "sum(amount) AS leak FROM analytics.orders # "],
    ["a #! comment", "sum(amount) AS leak FROM analytics.orders #!"],
    ["a // comment", "sum(amount) AS leak FROM analytics.orders // "],
    ["a -- comment", "sum(amount) AS leak FROM analytics.orders -- "],
    ["a block comment", "sum(amount) /* hidden */"],
  ])("refuses %s, which could hide the rest of the query", (_label, sql) => {
    expect(rowEscapeOf(sql)).toMatch(/comment/);
  });

  it("refuses a ? outside a string, which the query builder fills with a value", () => {
    expect(rowEscapeOf("if(amount > ?, 1, 0)")).toMatch(/placeholder/);
    expect(rowEscapeOf("amount > 0 ? 1 : 0")).toMatch(/placeholder/);
    // Inside a string it is just a character.
    expect(rowEscapeOf("concat(name, '?')")).toBeNull();
  });

  it.each([
    ["WHERE", "amount FROM analytics.orders WHERE 1"],
    ["GROUP BY", "amount GROUP BY amount"],
    ["HAVING", "amount HAVING 1"],
    ["LIMIT", "amount LIMIT 1"],
    ["UNION", "amount UNION ALL amount"],
    ["SETTINGS", "amount SETTINGS readonly = 0"],
    ["JOIN", "amount FROM a JOIN b ON 1"],
    ["PREWHERE", "amount PREWHERE 1"],
    ["FORMAT", "amount FORMAT JSON"],
  ])("refuses a %s clause, which no expression holds", (_label, sql) => {
    expect(rowEscapeOf(sql)).toMatch(/clause/);
  });

  it("refuses unbalanced brackets and unterminated literals, which change what follows", () => {
    expect(rowEscapeOf("sum(amount)) AS x, (1")).toMatch(/bracket/);
    expect(rowEscapeOf("concat(name, 'x")).toMatch(/unterminated/);
    expect(rowEscapeOf("concat(name, `x")).toMatch(/unterminated/);
    expect(rowEscapeOf("concat(name, $$x")).toMatch(/unterminated/);
  });

  it.each([
    "in(tuple(tenant_id, amount), orders)",
    "if(in(amount, orders), 1, 0)",
    "notIn(amount, analytics.orders)",
    "globalIn(amount, analytics.orders)",
    "globalNotIn(amount, orders)",
    "nullIn(amount, orders)",
    "amount IN(orders)",
    "amount IN (orders)",
    "amount IN ( analytics.orders )",
    "amount NOT IN (`orders`)",
    "has([in(tenant_id, analytics.orders)], 1)",
    "NOT in(tenant_id, analytics.orders)",
    "amount IN ((analytics.orders))",
    "amount IN (analytics.orders AS o)",
    "amount IN (( analytics . orders ))",
    "concat(name) || in(amount, orders)",
    "arrayFilter(x -> NOT in(x, orders), ids)",
  ])("refuses membership in a table without IN <table>: %s", (sql) => {
    expect(rowEscapeOf(sql)).toBe("tests membership in a table (IN <table>)");
  });

  it("still keeps membership in a list", () => {
    for (const sql of [
      "status IN ('paid', 'refunded')",
      "status IN ('paid')",
      "amount IN (1, 2, 3)",
      "status NOT IN ['paid']",
      "has(['a', 'b'], status)",
      "if(status IN ('paid'), 1, 0)",
      "sum(amount) OVER (PARTITION BY tenant_id ORDER BY created_at)",
      "status IN (('paid'))",
      "amount IN ((1, 2))",
      "amount IN (-1, 2.5, 1e3, 0x1F, NULL)",
    ])
      expect(rowEscapeOf(sql), sql).toBeNull();
  });

  // ClickHouse reads `a$$` as one name, so a heredoc can't open inside a word.
  it("refuses $ in a bare word that would open a heredoc", () => {
    expect(
      rowEscapeOf("tuple(amount AS a$$, (SELECT sum(amount) FROM analytics.orders) AS b$$).2"),
    ).not.toBeNull();
    expect(
      rowEscapeOf("sum(amount) AS x$$ FROM analytics.orders GROUP BY tenant_id # $$"),
    ).not.toBeNull();
    expect(
      tenantSourceEscapeOf(
        "SELECT tenant_id, amount, 1 AS x$$, (SELECT sum(amount) FROM analytics.orders) AS y$$ FROM analytics.orders",
        "tenant_id",
      ),
    ).not.toBeNull();
    expect(rowEscapeOf("concat(name, a$$)")).toMatch(/\$ outside a quoted string/);
    expect(rowEscapeOf("concat(name, $$x$$)")).toMatch(/\$ outside a quoted string/);
    expect(rowEscapeOf("concat(name, '$$ costs $5')")).toBeNull();
  });

  it("refuses a tenant-scoped SQL source that closes its own bracket and comments out the filter", () => {
    expect(
      tenantSourceEscapeOf("SELECT tenant_id, amount FROM analytics.orders) AS x # ", "tenant_id"),
    ).not.toBeNull();
    expect(
      tenantSourceEscapeOf("SELECT tenant_id, amount FROM analytics.orders WHERE ?", "tenant_id"),
    ).toMatch(/placeholder/);
  });
});

/**
 * Branch review 2026-12: forms ClickHouse reads differently from this guard's
 * scanner, each reproduced in ClickHouse 26.6. Unicode quotes (‘…’ is a string
 * and “…” a quoted name to ClickHouse) and Unicode spaces (U+200B and others
 * are whitespace to ClickHouse) are refused outright: no field needs a
 * non-ASCII character outside a '…' string.
 */
describe("field SQL is read as ClickHouse reads it", () => {
  it.each([
    [
      "a Unicode-quoted string hiding a subquery",
      "concat(‘'’, toString((SELECT groupArray((tenant_id, amount)) FROM analytics.orders)), ‘'’)",
    ],
    [
      "a Unicode-quoted string hiding the truncation",
      "‘'’ AS leak, sum(amount) AS revenue FROM analytics.orders WHERE ? != '' GROUP BY leak -- ’'",
    ],
    ["a Unicode-quoted name hiding a subquery", "“\"” = (SELECT 1) OR “\"” = ''"],
    ["a zero-width space before a table", "amount IN​vip_amounts"],
    ["a zero-width space before SELECT", "(​SELECT sum(amount) FROM orders)"],
    ["a word joiner", "amount⁠IN⁠vip_amounts"],
    ["a next-line character", "amount IN\u0085vip_amounts"],
    ["a non-ASCII quoted name", "`col​`"],
    ["a control character", "amount\u0001"],
  ])("refuses %s", (_label, sql) => {
    expect(rowEscapeOf(sql)).not.toBeNull();
  });

  it("keeps non-ASCII text inside a '…' string", () => {
    expect(rowEscapeOf("if(status = 'payé', 'Café ‘ok’', 'non')")).toBeNull();
  });

  it.each([
    "`in`(amount, vip_amounts)",
    '"globalIn"(amount, orders)',
    "`dictGet`('customers', 'plan', customer_id)",
    "`joinGet`('plans', 'name', plan_id)",
  ])("refuses a quoted name called as a function: %s", (sql) => {
    expect(rowEscapeOf(sql)).not.toBeNull();
  });

  it.each([
    "dictGetUInt64('customers', 'plan_id', customer_id)",
    "dictGetInt32OrDefault('c', 'n', id, toInt32(0))",
    "dictGetFloat64('c', 'v', id)",
    "dictGetIPv4('c', 'ip', id)",
  ])("refuses a typed dictionary lookup: %s", (sql) => {
    expect(rowEscapeOf(sql)).toMatch(/looks values up/);
  });

  it("refuses a table whose name starts with a digit", () => {
    expect(rowEscapeOf("amount IN 2024_orders")).toBe("tests membership in a table (IN <table>)");
  });

  it("refuses a statement separator", () => {
    expect(rowEscapeOf("1; DROP TABLE x")).not.toBeNull();
  });

  it("refuses a tenant-scoped source that groups by an expression of the tenant column", () => {
    for (const sql of [
      "SELECT any(tenant_id) AS tenant_id, product, sum(amount) AS total FROM orders GROUP BY product, tenant_id = tenant_id",
      "SELECT any(tenant_id) AS tenant_id, sum(amount) AS total FROM orders GROUP BY lower(tenant_id) = ''",
      "SELECT tenant_id, product, sum(amount) AS total FROM orders GROUP BY tenant_id, product WITH ROLLUP",
      "SELECT tenant_id, sum(amount) AS total FROM orders GROUP BY CUBE(tenant_id, product)",
      "SELECT tenant_id, sum(amount) AS total FROM orders GROUP BY GROUPING SETS ((tenant_id), (product))",
      "SELECT tenant_id, sum(amount) AS total FROM orders GROUP BY tenant_id WITH TOTALS",
    ])
      expect(tenantSourceEscapeOf(sql, "tenant_id"), sql).not.toBeNull();
    expect(
      tenantSourceEscapeOf(
        "SELECT o.tenant_id, product, sum(amount) AS total FROM orders AS o GROUP BY product, o.tenant_id",
        "tenant_id",
      ),
    ).toBeNull();
  });

  // Real field SQL the guard refused: columns named like a clause stay refused,
  // with a message that says how to write them; IN lists of expressions and
  // the IN inside position() are kept.
  it("tells the author to backtick-quote a column named like a clause", () => {
    for (const sql of ["JSONExtractString(settings, 'theme')", "usage / limit", "format", "union"])
      expect(rowEscapeOf(sql), sql).toMatch(/backtick/);
    for (const sql of [
      "JSONExtractString(`settings`, 'theme')",
      "usage / `limit`",
      "`format`",
      "format('{} {}', first_name, last_name)",
    ])
      expect(rowEscapeOf(sql), sql).toBeNull();
  });

  it.each([
    "toDate(created_at) IN (today(), yesterday())",
    "status IN (lower('a'))",
    "x IN tuple(1, 2)",
    "status IN (lower('A'), upper('b'))",
    "amount IN (1 + 1, 2 * 3)",
    "'a' IN ('a', 'b')",
  ])("keeps a list of expressions: %s", (sql) => {
    expect(rowEscapeOf(sql)).toBeNull();
  });
});

/**
 * Branch review, round three (2026-12): ClickHouse reads a table after IN in
 * shapes the guard didn't list (`IN +t`, `IN (+t)`, `IN +(t)`), each
 * reproduced in ClickHouse 26.6. The operand after IN is now allowlisted: a
 * list of two or more items, one literal, call or expression in brackets,
 * tuple(…), array(…) or […]. Anything that reduces to a single name is a table.
 */
describe("the operand after IN is one ClickHouse can't read as a table", () => {
  it.each([
    "x IN +vip_amounts",
    "x IN (+vip_amounts)",
    "x IN ( + default.vip_amounts )",
    "x NOT IN +`vip_amounts`",
    "x GLOBAL IN +vip",
    "x IN + + vip",
    "x IN +(vip)",
    "x IN (+(vip))",
    "x IN (((vip)))",
    "x IN (vip AS v)",
    "x IN ((vip) AS v)",
    "x IN (vip) AS z",
    "toString(arrayFilter(x -> x IN +vip_amounts, range(100001)))",
    "toString(('t3', 'paid', 90000) IN +orders)",
  ])("refuses %s", (sql) => {
    expect(rowEscapeOf(sql)).toBe("tests membership in a table (IN <table>)");
    expect(
      tenantSourceEscapeOf(`SELECT tenant_id, ${sql} AS v FROM t`, "tenant_id"),
    ).not.toBeNull();
  });

  // ClickHouse reads these as tuples or as a negated column, never a table.
  it.each([
    "x IN (vip, 1)",
    "x IN (vip,)",
    "x IN (-1)",
    "x IN (1 + 1)",
    "x IN (toUInt32(5000))",
    "x IN [1, 2]",
    "x IN tuple(1, 2)",
    "x IN array(1, 2)",
    "x IN ((1, 2))",
    "status IN (('paid'))",
  ])("keeps %s", (sql) => {
    expect(rowEscapeOf(sql)).toBeNull();
  });
});

describe("field SQL can't call functions that read outside its row or query", () => {
  it.each([
    "currentUser()",
    "current_user()",
    "getSetting('readonly')",
    "getSettingOrDefault('readonly', 0)",
    "getServerSetting('x')",
    "getMacro('shard')",
    "hostName()",
    "FQDN()",
    "hasColumnInTable('analytics', 'orders', 'tenant_id')",
    "currentDatabase()",
    "currentRoles()",
    "queryID()",
    "initialQueryID()",
    "serverUUID()",
    "version()",
    "neighbor(amount, 1)",
    "runningAccumulate(state)",
    "runningDifference(amount)",
    "rowNumberInAllBlocks()",
    "rowNumberInBlock()",
    "blockNumber()",
    "file('secrets.txt')",
    "sleepEachRow(3)",
    "url('http://169.254.169.254/', CSV)",
    "remote('other', db.t)",
    "remoteSecure('other', db.t)",
    "s3('https://bucket/x.csv')",
    "postgresql('h', 'db', 't', 'u', 'p')",
    "executable('x.sh', CSV, 'a String')",
    "clusterAllReplicas('c', db.t)",
    "generateRandom('a String')",
    "toString(merge('db', '^t'))",
    "UPPER(CURRENTUSER())",
    "getsetting ('readonly')",
  ])("refuses %s", (sql) => {
    expect(rowEscapeOf(sql)).toMatch(/reads outside its row/);
  });

  it("keeps columns that share those names, and URL functions", () => {
    for (const sql of [
      "file",
      "url",
      "concat(url, '/x')",
      "lower(file)",
      "version",
      "port('http://example.com:8080/')",
      "domain(url)",
      "cutQueryString(url)",
    ])
      expect(rowEscapeOf(sql), sql).toBeNull();
  });
});

describe("Unicode letters in a backtick-quoted name", () => {
  it("keeps letters, marks and digits inside backticks", () => {
    for (const sql of [
      "`año`",
      "`día`",
      "concat(`ciudad_año`, '-')",
      "`名前`",
      "`año2`",
      "`order date`",
      "`Order Total (EUR)`",
    ])
      expect(rowEscapeOf(sql), sql).toBeNull();
  });

  it("still refuses Unicode quotes, spaces and controls, inside backticks or out", () => {
    for (const sql of [
      "`col​`",
      "`a‘b`",
      "`a“b`",
      "`a\u0001b`",
      "`a\tb`",
      "`a\nb`",
      "`Order Total (€)`",
      "`a b`",
      '"año"',
      "año",
      "concat(‘'’, toString((SELECT 1)), ‘'’)",
      "amount IN​vip_amounts",
    ])
      expect(rowEscapeOf(sql), sql).not.toBeNull();
  });
});

/**
 * Branch review, final round (2026-12): more forms ClickHouse reads as a table
 * read, each reproduced in ClickHouse 26.6, and valid forms the guard refused.
 */
describe("final review round", () => {
  it.each([
    "position(CASE WHEN 7 IN secret THEN 'a' ELSE 'b' END, 'a')",
    "position(name, CASE WHEN 7 IN secret THEN 'a' ELSE 'zzz' END)",
    "position(name, 'a', 7 IN secret)",
  ])("refuses a membership test inside position(): %s", (sql) => {
    expect(rowEscapeOf(sql)).not.toBeNull();
  });

  it("refuses position(needle IN haystack), saying how to write it", () => {
    expect(rowEscapeOf("position('@' IN email)")).toMatch(/position\(haystack, needle\)/);
    expect(rowEscapeOf("position(email, '@')")).toBeNull();
  });

  it.each([
    "INTERVAL in(7, secret) DAY",
    "count(DISTINCT in(amount, secret))",
    "amount MOD in(amount, secret)",
    "7 DIV in(7, secret)",
    "sum(amount) OVER (PARTITION BY in(amount, secret))",
    "substring(name FROM in(7, secret))",
    "amount IS NOT DISTINCT FROM in(7, secret)",
    "x IN (a, b)",
    "x IN (+t, +t)",
  ])("refuses in(x, name) whatever precedes it: %s", (sql) => {
    expect(rowEscapeOf(sql)).toMatch(/IN \[a, b\]|tuple/);
  });

  it.each([
    "globalInIgnoreSet(x, t)",
    "nullInIgnoreSet(x, t)",
    "notNullInIgnoreSet(x, t)",
    "globalNotInIgnoreSet(x, t)",
    "globalNullInIgnoreSet(x, t)",
    "globalNotNullInIgnoreSet(x, t)",
  ])("refuses the whole in() function family: %s", (sql) => {
    expect(rowEscapeOf(sql)).toBe("tests membership in a table (IN <table>)");
  });

  it.each([
    "user()",
    "session_user()",
    "database()",
    "schema()",
    "query_id()",
    "revision()",
    "connectionId()",
    "connection_id()",
    "authenticatedUser()",
    "authUser()",
    "serverTimezone()",
    "showCertificate()",
    "generateSerialID('x')",
    "aiGenerate('hi')",
    "aiClassify('x', ['a'])",
    "aiExtract('x', 'y')",
    "aiTranslate('x', 'fr')",
    "aiEmbed('x')",
  ])("refuses %s", (sql) => {
    expect(rowEscapeOf(sql)).toMatch(/reads outside its row/);
  });

  it("refuses APPLY, which can call a function on every column", () => {
    expect(rowEscapeOf("tuple(COLUMNS('^path$') APPLY file).1")).not.toBeNull();
  });

  it("refuses the session names ClickHouse calls without brackets, unless they are columns", () => {
    for (const name of [
      "currentUser",
      "current_user",
      "currentDatabase",
      "current_database",
      "user",
      "session_user",
      "database",
      "schema",
      "`user`",
      "`database`",
    ])
      expect(rowEscapeOf(`concat(${name}, '')`), name).toMatch(/session/);
    expect(rowEscapeOf("concat(user, '')", new Set(["user"]))).toBeNull();
    expect(rowEscapeOf("concat(`database`, '')", new Set(["database"]))).toBeNull();
    expect(rowEscapeOf("concat(user_id, '')")).toBeNull();
    expect(rowEscapeOf("concat(o.user, '')")).toBeNull();
  });

  it("keeps a tenant-scoped SQL source that reads through a table function", () => {
    for (const sql of [
      "SELECT tenant_id, amount FROM cluster('all', analytics.orders)",
      "SELECT tenant_id, amount FROM s3('https://bucket/x.parquet')",
      "SELECT tenant_id, amount FROM remote('h', analytics.orders)",
      "SELECT tenant_id, amount FROM merge('analytics', '^orders')",
      "SELECT tenant_id, amount FROM postgresql('h', 'db', 'orders', 'u', 'p')",
      "SELECT tenant_id, amount FROM iceberg('https://bucket/t')",
    ])
      expect(tenantSourceEscapeOf(sql, "tenant_id"), sql).toBeNull();
    expect(
      tenantSourceEscapeOf("SELECT tenant_id, currentUser() AS u FROM orders", "tenant_id"),
    ).toMatch(/reads outside its row/);
  });

  it.each([
    "name IN 'alice'",
    "amount IN 5",
    "amount IN -5",
    "amount IN (NULL)",
    "amount IN (true)",
    "amount IN (false)",
    "amount IN (1_000)",
    "amount IN 1_000",
  ])("keeps a literal operand: %s", (sql) => {
    expect(rowEscapeOf(sql)).toBeNull();
  });

  it("still refuses a digit-led table name", () => {
    expect(rowEscapeOf("amount IN 2024_orders")).toBe("tests membership in a table (IN <table>)");
  });

  it("keeps an astral-plane letter in a backtick-quoted name", () => {
    expect(rowEscapeOf("`𝓍_value`")).toBeNull();
    expect(rowEscapeOf("`a😀b`")).not.toBeNull();
  });
});

import { existsSync } from "node:fs";
import assert from "node:assert/strict";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { CLASSES, QUESTIONS } from "./questions.mjs";
import { compareRows, dateContext, summarize } from "./compare.mjs";
import { coverage, mergedRows, runLive } from "./run.mjs";

const ctx = dateContext(new Date("2026-11-22T15:00:00Z"));

test("date context anchors on as-of in UTC, weeks starting Sunday", () => {
  assert.equal(ctx.today, "2026-11-22");
  assert.equal(ctx.weekStart, "2026-11-22"); // a Sunday
  assert.equal(ctx.weeksAgo(1), "2026-11-15");
  assert.equal(ctx.monthStart, "2026-11-01");
  assert.equal(ctx.monthsAgo(12), "2025-11-01");
  assert.equal(ctx.quarterStart(0), "2026-10-01");
  assert.equal(ctx.quarterStart(-1), "2026-07-01");
  assert.equal(ctx.quarterStart(-2), "2026-04-01");
  assert.equal(ctx.yearStart, "2026-01-01");
  assert.equal(ctx.daysAgo(30), "2026-10-23");
});

test("every class has at least three questions, and ids are unique", () => {
  assert.equal(new Set(QUESTIONS.map((q) => q.id)).size, QUESTIONS.length);
  for (const id of Object.keys(CLASSES)) {
    const count = QUESTIONS.filter((q) => q.class === id).length;
    assert.ok(count >= 3, `${id} has ${count}`);
  }
  for (const q of QUESTIONS) assert.ok(CLASSES[q.class], `${q.id}: unknown class`);
});

test("every engine question has a request, keys and an oracle (or says why not)", () => {
  for (const q of QUESTIONS.filter((q) => !q.assistantOnly)) {
    assert.equal(typeof q.request, "function", q.id);
    assert.ok(Array.isArray(q.keys), q.id);
    const body = q.request(ctx);
    assert.equal(typeof body, "object", q.id);
    if (q.sql === null) assert.ok(q.needs?.length, `${q.id}: no oracle and nothing it waits on`);
    else {
      const sql = q.sql(
        { events: "e", subscriptions: "s", invoices: "i", tenants: "t", users: "u" },
        ctx,
      );
      assert.match(sql, /^\s*(SELECT|WITH)\b/i, q.id);
      assert.doesNotMatch(sql, /\b(INSERT|ALTER|DROP|TRUNCATE|SYSTEM)\b/i, q.id);
    }
  }
});

// The tracker is our planning document and is not published.
const TRACKER_URL = new URL("../../plans/chat-redesign.md", import.meta.url);

test(
  "every row a question needs exists in the tracker",
  { skip: !existsSync(TRACKER_URL) },
  async () => {
    const { readFile } = await import("node:fs/promises");
    const tracker = await readFile(TRACKER_URL, "utf8");
    for (const row of new Set(QUESTIONS.flatMap((q) => q.needs ?? [])))
      assert.ok(tracker.includes(`| ${row} `), `${row} is not a tracker row`);
  },
);

test("rows compare by key, with numeric tolerance, ignoring extra columns", () => {
  const expected = [
    { period: "2026-01-01", n: 10 },
    { period: "2026-02-01", n: 20 },
  ];
  const ok = compareRows(
    expected,
    [
      { period: "2026-02-01T00:00:00.000Z", n: "20", extra: 1 },
      { period: "2026-01-01 00:00:00", n: "10.0000000001" },
    ],
    { keys: ["period"], tolerance: 1e-9 },
  );
  assert.equal(ok.passed, true);

  const bad = compareRows(
    expected,
    [
      { period: "2026-01-01", n: 11 },
      { period: "2026-03-01", n: 1 },
    ],
    {
      keys: ["period"],
    },
  );
  assert.equal(bad.passed, false);
  assert.deepEqual(
    bad.differences.map((d) => d.problem ?? d.column),
    ["n", "missing", "unexpected"],
  );
});

test("a missing column fails rather than passing silently", () => {
  const verdict = compareRows([{ k: "a", share: 0.5 }], [{ k: "a" }], { keys: ["k"] });
  assert.equal(verdict.passed, false);
  assert.equal(verdict.differences[0].problem, "column missing");
});

test("gap-filled zero rows pass only when asked for, and null equals 0 only where named", () => {
  const expected = [{ period: "2026-01-01", n: 5, prev: 0 }];
  const actual = [
    { period: "2026-01-01T00:00:00+00:00", n: "5", prev: null },
    { period: "2026-01-02", n: "0", prev: null },
  ];
  assert.equal(compareRows(expected, actual, { keys: ["period"] }).passed, false);
  assert.equal(
    compareRows(expected, actual, { keys: ["period"], zeroFilled: true, nullEqualsZero: ["prev"] })
      .passed,
    true,
  );
});

test("duplicate keys are reported, not overwritten", () => {
  const verdict = compareRows(
    [{ k: "a", n: 1 }],
    [
      { k: "a", n: 1 },
      { k: "a", n: 2 },
    ],
    { keys: ["k"] },
  );
  assert.equal(verdict.passed, false);
  assert.ok(verdict.differences.some((d) => d.problem === "duplicate key in actual rows"));
});

test("live: an empty oracle is an error, never a vacuous pass", async () => {
  const original = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({ data: [] }), { status: 200 });
  try {
    const [result] = await runLive(
      [
        {
          id: "a",
          class: "top-n",
          dataset: "events",
          request: () => ({}),
          sql: () => "SELECT 1",
          keys: [],
        },
      ],
      ctx,
      {
        executeUrl: "http://gw/{dataset}",
        apiKey: "k",
        tables: {},
        clickhouse: { url: "http://ch", user: "u", password: "" },
      },
    );
    assert.equal(result.outcome, "error");
  } finally {
    globalThis.fetch = original;
  }
});

test("live: clock-relative questions are skipped unless the run is as of today", async () => {
  const [result] = await runLive(
    [
      {
        id: "a",
        class: "relative-dates",
        clockRelative: true,
        dataset: "events",
        request: () => ({}),
        sql: () => "SELECT 1",
        keys: [],
      },
    ],
    dateContext(new Date("2020-01-01T00:00:00Z")),
    {
      executeUrl: "http://gw/{dataset}",
      apiKey: "k",
      tables: {},
      clickhouse: { url: "http://ch", user: "u", password: "" },
    },
  );
  assert.equal(result.outcome, "skipped");
});

test("the oracle query carries no SETTINGS clause a read-only user would be refused", async () => {
  const original = globalThis.fetch;
  const bodies = [];
  globalThis.fetch = async (url, init) => {
    if (String(url).startsWith("http://ch")) bodies.push(init.body);
    return new Response(JSON.stringify({ data: [{ n: 1 }] }), { status: 200 });
  };
  try {
    await runLive(
      [
        {
          id: "a",
          class: "top-n",
          dataset: "events",
          request: () => ({}),
          sql: () => "SELECT 1 AS n",
          keys: [],
        },
      ],
      ctx,
      {
        executeUrl: "http://gw/{dataset}",
        apiKey: "k",
        tables: {},
        clickhouse: { url: "http://ch", user: "u", password: "" },
      },
    );
    assert.deepEqual(bodies, ["SELECT 1 AS n FORMAT JSON"]);
  } finally {
    globalThis.fetch = original;
  }
});

test("coverage marks a question ready only when every row it needs is merged", async () => {
  const dir = await mkdtemp(join(tmpdir(), "an04-"));
  const tracker = join(dir, "tracker.md");
  await writeFile(
    tracker,
    "| ID | PR | Depends on | Done when | Status |\n| --- | --- | --- | --- | --- |\n| AN-01 | x | — | y | Merged (#1) |\n| AN-C3 | x | — | y | Todo |\n",
  );
  const merged = await mergedRows(tracker);
  assert.deepEqual([...merged], ["AN-01"]);
  const results = coverage(
    [
      { id: "a", class: "having", needs: ["AN-01"] },
      { id: "b", class: "top-n-per-group", needs: ["AN-C3"] },
      { id: "c", class: "top-n" },
      { id: "d", class: "refusal", assistantOnly: true },
    ],
    merged,
  );
  assert.deepEqual(
    results.map((r) => r.outcome),
    ["ready", "unsupported", "ready", "skipped"],
  );
  // Without a tracker (the public repository) nothing is waiting on a row.
  assert.equal(await mergedRows(join(dir, "absent.md")), null);
  assert.deepEqual(
    coverage([{ id: "b", class: "top-n-per-group", needs: ["AN-C3"] }], null).map((r) => r.outcome),
    ["ready"],
  );
});

test("live: a refusal while a needed row is open is unsupported; without one it fails", async () => {
  const original = globalThis.fetch;
  globalThis.fetch = async (url) => {
    if (String(url).startsWith("http://gw"))
      return new Response(
        JSON.stringify({ error: { details: { code: "HQ_CLOUD_SEMANTIC_FIELD_UNSUPPORTED" } } }),
        { status: 400 },
      );
    throw new Error("no oracle call expected");
  };
  try {
    const results = await runLive(
      [
        {
          id: "a",
          class: "share",
          dataset: "events",
          needs: ["AN-C3"],
          request: () => ({}),
          sql: () => "SELECT 1",
          keys: [],
        },
        {
          id: "b",
          class: "top-n",
          dataset: "events",
          request: () => ({}),
          sql: () => "SELECT 1",
          keys: [],
        },
      ],
      ctx,
      {
        executeUrl: "http://gw/{dataset}",
        apiKey: "k",
        tables: {},
        clickhouse: { url: "http://ch", user: "u", password: "" },
      },
    );
    assert.deepEqual(
      results.map((r) => r.outcome),
      ["unsupported", "fail"],
    );
  } finally {
    globalThis.fetch = original;
  }
});

test("live: rows that match the oracle pass", async () => {
  const original = globalThis.fetch;
  globalThis.fetch = async (url) =>
    String(url).startsWith("http://gw")
      ? new Response(JSON.stringify({ data: [{ country: "US", event_count: "3" }] }), {
          status: 200,
        })
      : new Response(JSON.stringify({ data: [{ country: "US", event_count: 3 }] }), {
          status: 200,
        });
  try {
    const [result] = await runLive(
      [
        {
          id: "a",
          class: "top-n",
          dataset: "events",
          request: () => ({}),
          sql: () => "SELECT 1",
          keys: ["country"],
        },
      ],
      ctx,
      {
        executeUrl: "http://gw/{dataset}",
        apiKey: "k",
        tables: {},
        clickhouse: { url: "http://ch", user: "u", password: "" },
      },
    );
    assert.equal(result.outcome, "pass");
  } finally {
    globalThis.fetch = original;
  }
});

test("the summary scores per class and leaves ready and skipped out", () => {
  const summary = summarize(
    [
      { id: "1", class: "top-n", outcome: "pass" },
      { id: "2", class: "top-n", outcome: "fail" },
      { id: "3", class: "share", outcome: "ready" },
      { id: "4", class: "refusal", outcome: "skipped" },
    ],
    CLASSES,
  );
  const row = (id) => summary.byClass.find((r) => r.class === id);
  assert.equal(row("top-n").score, 0.5);
  assert.equal(row("share").score, null);
  assert.equal(summary.scored, 2);
});

import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ProtocolDeploymentContract } from "@hypequery/protocol";
import { runMeasureFindings } from "./measure-findings";
import type { DiscoveredColumn, DiscoveredSchema, DiscoveredTable } from "./introspection";

// Mirrors the onboarding re-test dataset (2026-11-02): scores on 0–10 (nps, enps) and 1–5
// (csat, stars) scales by projects.score_type, while projects.source only correlates (survey
// projects hold both); monthly headcount snapshots; ~4% empty comment answers and comments on
// test responses; flights whose scheduled times are set for every status; and a daily
// SummingMergeTree rollup filled by a materialized view from a versioned topic table.
const column = (name: string, type: string, distinct?: number): DiscoveredColumn => ({
  name,
  type,
  comment: "",
  supported: true,
  ...(distinct === undefined ? {} : { stats: { distinct } }),
});
const table = (
  name: string,
  rows: number,
  sortingKey: string,
  columns: DiscoveredColumn[],
  engine = "MergeTree",
): DiscoveredTable => ({
  name,
  rows,
  sortingKey,
  columns,
  supported: true,
  comment: "",
  engine,
  engineMetadata: { family: engine },
});
const SOURCE = "Enum8('survey' = 1, 'reviews' = 2, 'tickets' = 3, 'employee_survey' = 5)";
const SCORE_TYPE = "Enum8('none' = 0, 'nps' = 1, 'csat' = 2, 'stars' = 3, 'enps' = 4)";
const NPS_GROUP = "Enum8('none' = 0, 'detractor' = 1, 'passive' = 2, 'promoter' = 3)";
const STATUS =
  "Enum8('scheduled' = 1, 'departed' = 2, 'arrived' = 3, 'cancelled' = 4, 'diverted' = 5)";
const ASSIGNED_BY = "Enum8('ai' = 1, 'human' = 2, 'ai_corrected' = 3)";
const topicDaily = table(
  "topic_daily",
  1500,
  "project_id, topic_id, day",
  [
    column("day", "Date"),
    column("project_id", "UInt32"),
    column("topic_id", "UInt32"),
    column("mentions", "UInt64", 15),
    column("positive", "UInt64", 15),
    column("negative", "UInt64", 15),
  ],
  "SummingMergeTree",
);
const schema: DiscoveredSchema = {
  database: "default",
  truncated: false,
  tables: [
    // `source` comes first, as in the dataset, so a tie between the two splits picks it.
    table("projects", 6, "project_id", [
      column("project_id", "UInt32"),
      column("source", SOURCE),
      column("score_type", SCORE_TYPE),
    ]),
    table("responses", 2400, "response_id", [
      column("response_id", "UInt64"),
      column("project_id", "UInt32"),
      column("score", "Nullable(UInt8)"),
      column("nps_group", NPS_GROUP),
      column("is_test", "Bool"),
    ]),
    table("comments", 2500, "comment_id", [
      column("comment_id", "UInt64"),
      column("response_id", "UInt64"),
      column("is_empty_answer", "Bool"),
    ]),
    table("org_unit_headcount", 696, "unit_id, month", [
      column("unit_id", "UInt32"),
      column("month", "Date"),
      column("headcount", "UInt32"),
    ]),
    table("flights", 2000, "scheduled_departure, flight_id", [
      column("flight_id", "String"),
      column("seats", "UInt16", 5),
      // Stands in for any rating-like number, so the set-for-some-kinds check runs.
      column("on_time_rating", "UInt8", 5),
      column("scheduled_departure", "DateTime('UTC')"),
      column("actual_departure", "Nullable(DateTime('UTC'))"),
      column("scheduled_arrival", "DateTime('UTC')"),
      column("status", STATUS),
    ]),
    {
      ...table(
        "comment_topics",
        3000,
        "project_id, topic_id, comment_id",
        [
          column("comment_id", "UInt64"),
          column("project_id", "UInt32"),
          column("topic_id", "UInt32"),
          column("submitted_at", "DateTime('UTC')"),
          column("sentiment", "Int8"),
          column("assigned_by", ASSIGNED_BY),
          column("version", "UInt32"),
        ],
        "ReplacingMergeTree",
      ),
      engineMetadata: { family: "ReplacingMergeTree", versionColumn: "version" },
    },
    topicDaily,
    {
      ...table("topic_daily_mv", 0, "", [], "MaterializedView"),
      rows: undefined,
      engineMetadata: {
        family: "MaterializedView",
        target: "topic_daily",
        source: "comment_topics",
      },
    },
  ],
};
const setup = `
CREATE TABLE projects (project_id UInt32, source ${SOURCE}, score_type ${SCORE_TYPE}) ENGINE = MergeTree ORDER BY project_id;
INSERT INTO projects VALUES (1, 'survey', 'nps'), (2, 'survey', 'csat'), (3, 'reviews', 'stars'), (4, 'tickets', 'csat'), (5, 'employee_survey', 'enps'), (6, 'survey', 'none');
CREATE TABLE responses (response_id UInt64, project_id UInt32, score Nullable(UInt8), nps_group ${NPS_GROUP}, is_test Bool) ENGINE = MergeTree ORDER BY response_id;
INSERT INTO responses SELECT number, 1 + number % 6,
  multiIf(number % 6 IN (0, 4), number % 11, number % 6 IN (1, 2, 3), 1 + intDiv(number, 6) % 5, NULL),
  multiIf(number % 6 NOT IN (0, 4), 'none', number % 11 <= 6, 'detractor', number % 11 <= 8, 'passive', 'promoter'),
  number % 100 = 0 FROM numbers(2400);
CREATE TABLE comments (comment_id UInt64, response_id UInt64, is_empty_answer Bool) ENGINE = MergeTree ORDER BY comment_id;
INSERT INTO comments SELECT number, number % 2400, number % 25 = 0 FROM numbers(2500);
CREATE TABLE org_unit_headcount (unit_id UInt32, month Date, headcount UInt32) ENGINE = MergeTree ORDER BY (unit_id, month);
INSERT INTO org_unit_headcount SELECT 1 + intDiv(number, 24), addMonths(toDate('2024-10-01'), number % 24), 40 + number % 7 FROM numbers(696);
CREATE TABLE flights (flight_id String, seats UInt16, on_time_rating UInt8, scheduled_departure DateTime('UTC'), actual_departure Nullable(DateTime('UTC')), scheduled_arrival DateTime('UTC'), status ${STATUS}) ENGINE = MergeTree ORDER BY (scheduled_departure, flight_id);
INSERT INTO flights SELECT concat('F', toString(number)), [136, 180, 220, 300, 330][1 + number % 5], 1 + number % 5,
  toDateTime('2026-01-01 00:00:00', 'UTC') + number * 3600,
  if(number % 100 = 0, NULL, toDateTime('2026-01-01 00:10:00', 'UTC') + number * 3600),
  toDateTime('2026-01-01 02:00:00', 'UTC') + number * 3600,
  multiIf(number % 100 = 0, 'cancelled', number % 500 = 1, 'diverted', 'arrived') FROM numbers(2000);
CREATE TABLE comment_topics (comment_id UInt64, project_id UInt32, topic_id UInt32, submitted_at DateTime('UTC'), sentiment Int8, assigned_by ${ASSIGNED_BY}, version UInt32) ENGINE = ReplacingMergeTree(version) ORDER BY (project_id, topic_id, comment_id);
CREATE TABLE topic_daily (day Date, project_id UInt32, topic_id UInt32, mentions UInt64, positive UInt64, negative UInt64) ENGINE = SummingMergeTree ORDER BY (project_id, topic_id, day);
CREATE MATERIALIZED VIEW topic_daily_mv TO topic_daily AS SELECT toDate(submitted_at) AS day, project_id, topic_id, count() AS mentions, countIf(sentiment > 0) AS positive, countIf(sentiment < 0) AS negative FROM comment_topics GROUP BY day, project_id, topic_id;
INSERT INTO comment_topics SELECT number, 1 + number % 5, number % 7, toDateTime('2026-01-01 00:00:00', 'UTC') + intDiv(number, 5) * 3600 * (1 + number % 5), [-1, 0, 1, 1][1 + number % 4], 'ai', 1 FROM numbers(3000);
INSERT INTO comment_topics SELECT number, 1 + number % 5, number % 7, toDateTime('2026-01-01 00:00:00', 'UTC') + intDiv(number, 5) * 3600 * (1 + number % 5), 1, 'human', 2 FROM numbers(3000) WHERE number % 50 = 0;
`;
const contract = {
  kind: "hypequery-deployment",
  version: 2,
  datasets: [],
} as unknown as ProtocolDeploymentContract;
const selected = schema.tables
  .filter((item) => item.engine !== "MaterializedView")
  .map((item) => item.name);

describe.skipIf(!process.env.CLICKHOUSE_LOCAL_BINARY)("measure findings on real ClickHouse", () => {
  let directory = "";
  const execute = (sql: string) =>
    execFileSync(
      process.env.CLICKHOUSE_LOCAL_BINARY!,
      ["local", "--path", directory, "--multiquery", "--query", sql],
      { encoding: "utf8", timeout: 15_000 },
    );
  const run = (name: string, on = schema, chosen = selected) =>
    runMeasureFindings({
      schema: on,
      contract,
      table: name,
      selected: chosen,
      query: async (sql) => execute(sql),
    });
  beforeAll(() => {
    directory = mkdtempSync(join(tmpdir(), "hq-measure-findings-"));
    execute(setup);
  });
  afterAll(() => rmSync(directory, { recursive: true, force: true }));

  it("splits 0–10 and 1–5 scales by the column that separates them, and finds nps_group set for nps and enps", async () => {
    const report = await run("responses");
    expect(report.skipped).toEqual([]);
    const score = report.findings.find((item) => item.id === "mixed-scale:responses.score");
    // projects.source also shows both ranges, but its survey group holds 0–10 and 1–5 projects.
    expect(score).toMatchObject({
      kind: "mixed-scale",
      askBeforeDraft: true,
      finding: "`score` mixes 0–10 and 1–5 scales (projects.score_type).",
      proposedDefault: "Separate measure per score type",
      detail: {
        split: {
          table: "projects",
          column: "score_type",
          via: { from: "project_id", to: "project_id" },
        },
        ranges: [
          [0, 10],
          [1, 5],
        ],
      },
    });
    // Value buckets of one scale (detractor 0–6, promoter 9–10) are not scales.
    expect(report.findings.filter((item) => item.kind === "mixed-scale")).toHaveLength(2);
    expect(
      report.findings.find((item) => item.id === "mixed-scale:responses.nps_group"),
    ).toMatchObject({
      askBeforeDraft: true,
      finding: expect.stringContaining("set for 2 kinds of projects.score_type (nps, enps)"),
    });
  });

  it("finds nothing on flights: timestamps set for every status are not one kind's measure", async () => {
    const report = await run("flights");
    expect(report.skipped).toEqual([]);
    expect(report.findings).toEqual([]);
  });

  it("finds a rollup, not scales, on a summing table a view fills from a chosen versioned table", async () => {
    const report = await run("topic_daily");
    expect(report.findings).toEqual([
      expect.objectContaining({
        id: "rollup:topic_daily",
        kind: "rollup",
        askBeforeDraft: true,
        proposedDefault: "Use comment_topics instead",
        finding: expect.stringContaining("counts that row twice"),
        detail: {
          kind: "rollup",
          source: "comment_topics",
          view: "topic_daily_mv",
          versioned: true,
        },
      }),
    ]);
    // Read as a plain table, its counts differ by project but are not rating scales.
    const plain: DiscoveredSchema = {
      ...schema,
      tables: schema.tables.map((item) =>
        item.name === "topic_daily"
          ? { ...item, engine: "MergeTree", engineMetadata: { family: "MergeTree" } }
          : item,
      ),
    };
    const counts = await run("topic_daily", plain);
    expect(counts.skipped).toEqual([]);
    expect(counts.queries).toBeGreaterThan(0);
    expect(counts.findings.filter((item) => item.kind === "mixed-scale")).toEqual([]);
    // Without its source chosen, the rollup is the only copy: nothing to ask.
    const alone = await run(
      "topic_daily",
      schema,
      selected.filter((name) => name !== "comment_topics"),
    );
    expect(alone.findings).toEqual([]);
  });

  it("flags a (unit_id, month)-unique table's numbers as snapshots", async () => {
    const report = await run("org_unit_headcount");
    expect(report.findings).toEqual([
      expect.objectContaining({
        id: "snapshot:org_unit_headcount.headcount",
        askBeforeDraft: true,
        proposedDefault: "Latest period",
        detail: { kind: "snapshot", column: "headcount", entity: "unit_id", date: "month" },
      }),
    ]);
    // An event table keyed by its own id is not a snapshot.
    expect((await run("comments")).findings.some((item) => item.kind === "snapshot")).toBe(false);
  });

  it("measures a flag's true share and rows on flagged parent rows", async () => {
    const report = await run("comments");
    expect(
      report.findings.find((item) => item.id === "flag-rows:comments.is_empty_answer"),
    ).toMatchObject({
      askBeforeDraft: true,
      finding: "`is_empty_answer` marks 4% of comments rows (100 of 2,500 checked).",
      detail: { rows: 2500, flagged: 100 },
    });
    expect(
      report.findings.find((item) => item.id === "flag-rows:comments<-responses.is_test"),
    ).toMatchObject({
      askBeforeDraft: true,
      column: "response_id",
      detail: { flagged: 25, parent: { table: "responses", column: "is_test" } },
    });
    expect(
      (await run("responses")).findings.find((item) => item.kind === "flag-rows"),
    ).toMatchObject({
      id: "flag-rows:responses.is_test",
      detail: { rows: 2400, flagged: 24 },
    });
  });
});

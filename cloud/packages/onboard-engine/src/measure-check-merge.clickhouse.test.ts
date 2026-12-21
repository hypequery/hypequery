import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { DiscoveredTable } from "./introspection";
import { runMeasureChecks } from "./measure-checks";
import { parseAggregateView } from "./view-definition";
import { mergeModel, mergeSchema } from "./measure-check-merge.fixtures";

const binary = process.env.CLICKHOUSE_LOCAL_BINARY;
let directory: string;
const query = async (sql: string) =>
  execFileSync(binary!, ["local", "--path", directory, "--multiquery", "--query", sql], {
    encoding: "utf8",
    timeout: 20_000,
    stdio: ["pipe", "pipe", "pipe"],
  });
async function viewFor(target: string): Promise<DiscoveredTable> {
  // The same extraction discovery runs, then the same parser.
  const select = (
    await query(
      `SELECT extract(create_table_query, ' AS (SELECT .*)$') FROM system.tables WHERE name = '${target}_mv' FORMAT TSVRaw`,
    )
  ).trim();
  return {
    name: `${target}_mv`,
    supported: true,
    comment: "",
    engine: "MaterializedView",
    engineMetadata: { family: "MaterializedView", target },
    columns: [],
    viewDefinition: parseAggregateView(select, "default"),
  };
}

describe.runIf(Boolean(binary))("merge measures on real ClickHouse", () => {
  beforeAll(async () => {
    directory = await mkdtemp(path.join(tmpdir(), "hq-n39-live-"));
    await query(`
      CREATE TABLE events (user_id Nullable(UUID), event_time DateTime, kind String) ENGINE = MergeTree ORDER BY event_time;
      CREATE TABLE daily_active_users (day Date, users AggregateFunction(uniq, Nullable(UUID))) ENGINE = AggregatingMergeTree ORDER BY day;
      CREATE TABLE late (day Date, users AggregateFunction(uniq, Nullable(UUID))) ENGINE = AggregatingMergeTree ORDER BY day;
      CREATE MATERIALIZED VIEW daily_active_users_mv TO daily_active_users AS SELECT toDate(event_time) AS day, uniqState(user_id) AS users FROM events WHERE kind != 'test' AND user_id IS NOT NULL GROUP BY day;
      INSERT INTO events SELECT if(number % 40 = 0, NULL, generateUUIDv4()), toDateTime('2026-10-01 00:00:00') + number * 7, if(number % 9 = 0, 'test', 'view') FROM numbers(150000);
      CREATE MATERIALIZED VIEW late_mv TO late AS SELECT toDate(event_time) AS day, uniqState(user_id) AS users FROM events WHERE kind != 'test' AND user_id IS NOT NULL GROUP BY day;
      INSERT INTO events SELECT generateUUIDv4(), toDateTime('2026-10-11 00:00:00') + number * 3, 'view' FROM numbers(1000);
    `);
  });
  afterAll(async () => {
    if (directory) await rm(directory, { recursive: true, force: true });
  });
  it("passes a view that holds every source row, merged across its latest days", async () => {
    const dau = await viewFor("daily_active_users");
    expect(dau.viewDefinition?.where).toEqual([
      { column: "kind", operator: "!=", literal: "'test'" },
      { column: "user_id", operator: "IS NOT NULL" },
    ]);
    const checks = await runMeasureChecks(mergeSchema([dau]), mergeModel(), query);
    expect(checks.map((check) => [check.check, check.outcome])).toEqual([
      ["M1", "passed"],
      ["M2", "passed"],
    ]);
  });
  it("fails a view created after some of its days' rows were inserted", async () => {
    const late = await viewFor("late");
    const schema = mergeSchema([late]);
    const target = schema.tables[0]!;
    const checks = await runMeasureChecks(
      { ...schema, tables: [{ ...target, name: "late" }, ...schema.tables.slice(1)] },
      {
        ...mergeModel(),
        datasets: mergeModel().datasets.map((dataset) => ({ ...dataset, source: "late" })),
      },
      query,
    );
    expect(checks.find((check) => check.check === "M2")?.outcome).toBe("failed");
  });
});

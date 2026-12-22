import { describe, expect, it, vi } from "vitest";
import { mergeModel, mergeSchema, view } from "./measure-check-merge.fixtures";
import { runMeasureChecks, type VerificationQuery } from "./measure-checks";

const row = (overrides: object = {}) =>
  JSON.stringify({
    primary_value: "1200",
    secondary_value: "1200",
    primary_rows: "7",
    secondary_rows: "9000",
    populated: "7",
    complete: 1,
    groups: "7",
    ...overrides,
  });

describe("merge measures against their view's source", () => {
  it("checks stored states with FINAL (M1) and against the source rows (M2)", async () => {
    const query = vi.fn<VerificationQuery>(async (sql) =>
      sql.includes("hq_groups") ? row() : row({ secondary_rows: "5" }),
    );
    const checks = await runMeasureChecks(mergeSchema(), mergeModel(), query);
    const [m1, m2] = query.mock.calls.map(([sql]) => sql);
    expect(m1).toContain("uniqMerge(`users`)");
    expect(m1).toContain("`daily_active_users` FINAL");
    expect(m2).toBe(
      "WITH hq_groups AS (SELECT DISTINCT `day` FROM `daily_active_users` WHERE `day` < toDate(now() - INTERVAL 1 DAY) ORDER BY `day` DESC LIMIT 7) SELECT p.value AS primary_value, s.value AS secondary_value, p.rows AS primary_rows, s.rows AS secondary_rows, p.populated AS populated, 1 AS complete, p.groups AS groups FROM (SELECT toString(uniqMerge(`users`)) AS value, toString(count()) AS rows, toString(count(`users`)) AS populated, toString(uniqExact(tuple(`day`))) AS groups FROM `daily_active_users` WHERE tuple(`day`) IN (SELECT tuple(`day`) FROM hq_groups)) AS p CROSS JOIN (SELECT toString(uniq(`user_id`)) AS value, toString(count()) AS rows FROM `events` WHERE `kind` != 'test' AND tuple(toDate(`event_time`)) IN (SELECT tuple(`day`) FROM hq_groups)) AS s FORMAT JSONEachRow",
    );
    expect(checks.map((check) => [check.check, check.outcome])).toEqual([
      ["M1", "passed"],
      ["M2", "passed"],
    ]);
    expect(checks[1]?.reason).toBe(
      "The stored states, merged over the latest 7 groups, match uniq(user_id) over events for the same rows.",
    );
  });
  it("fails, with no confirmation route, when the states and the source disagree", async () => {
    const checks = await runMeasureChecks(mergeSchema(), mergeModel(), async (sql) =>
      sql.includes("hq_groups") ? row({ secondary_value: "1260" }) : row(),
    );
    const m2 = checks.find((check) => check.check === "M2");
    expect(m2).toMatchObject({ outcome: "failed", impactPercent: 5 });
    expect(m2?.coverage).toBeUndefined();
    expect(m2?.reason).toContain("Fix the view, or build this measure from events.");
  });
  it("leaves M2 to a member's confirmation when the app can't read the view", async () => {
    const unread = { ...view, viewDefinition: undefined };
    const checks = await runMeasureChecks(mergeSchema([unread]), mergeModel(), async () => row());
    expect(checks.find((check) => check.check === "M2")).toMatchObject({
      outcome: "skipped",
      coverage: "no-verifier",
      reason:
        "The view that fills daily_active_users couldn't be read as a simple aggregation, so its stored states can't be checked against their source.",
    });
    const two = await runMeasureChecks(
      mergeSchema([view, { ...view, name: "other_mv" }]),
      mergeModel(),
      async () => row(),
    );
    expect(two.find((check) => check.check === "M2")?.reason).toMatch(/More than one view/);
  });
  it("has no source route when the view's source doesn't keep its rows", async () => {
    const schema = mergeSchema();
    const tables = schema.tables.map((table) =>
      table.name === "events" ? { ...table, engine: "Null" } : table,
    );
    const checks = await runMeasureChecks({ ...schema, tables }, mergeModel(), async () => row());
    expect(checks.find((check) => check.check === "M2")).toMatchObject({
      outcome: "skipped",
      coverage: "no-verifier",
      reason:
        "The view reads events, a Null table that doesn't keep the rows it passed on, so its stored states can't be compared with it.",
    });
  });
  it("compares the latest settled days first when the view also groups by another column", async () => {
    const query = vi.fn<VerificationQuery>(async () => row());
    const schema = mergeSchema([
      {
        ...view,
        viewDefinition: {
          ...view.viewDefinition!,
          groups: [
            { column: "kind", sourceColumn: "kind" },
            { column: "day", sourceColumn: "event_time", bucket: "toDate" },
          ],
        },
      },
    ]);
    const tables = schema.tables.map((table) =>
      table.name === "daily_active_users"
        ? {
            ...table,
            columns: [...table.columns, { ...table.columns[0]!, name: "kind", type: "String" }],
          }
        : table,
    );
    await runMeasureChecks({ ...schema, tables }, mergeModel(), query);
    expect(query.mock.calls[1]?.[0]).toContain(
      "WHERE `day` < toDate(now() - INTERVAL 1 DAY) ORDER BY `day` DESC, `kind` DESC LIMIT 7",
    );
  });
  it("still has no verifier for other aggregations over stored states", async () => {
    const query = vi.fn<VerificationQuery>(async () => row());
    const checks = await runMeasureChecks(mergeSchema(), mergeModel("count"), query);
    expect(query).not.toHaveBeenCalled();
    expect(checks.every((check) => check.coverage === "no-verifier")).toBe(true);
    expect(checks[0]?.reason).toBe(
      "This table stores aggregate states, which only a merge measure reads correctly; this measure has no independent route.",
    );
  });
});

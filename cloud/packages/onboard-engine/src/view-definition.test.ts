import { describe, expect, it } from "vitest";
import { parseAggregateView, viewSourceTable } from "./view-definition";

const parse = (select: string) => parseAggregateView(select, "hq_saas");

describe("a view's one source table", () => {
  it("reads the source of a plain rollup view that isn't an aggregate-state shape", () => {
    const select =
      "SELECT toDate(submitted_at) AS day, project_id, topic_id, count() AS mentions, countIf(sentiment > 0) AS positive FROM hq_saas.comment_topics GROUP BY day, project_id, topic_id";
    expect(parse(select)).toBeUndefined();
    expect(viewSourceTable(select, "hq_saas")).toBe("comment_topics");
    expect(viewSourceTable("SELECT * FROM other.events", "hq_saas")).toBeUndefined();
    expect(
      viewSourceTable("SELECT a FROM hq_saas.x JOIN hq_saas.y USING id", "hq_saas"),
    ).toBeUndefined();
    expect(
      viewSourceTable("SELECT a FROM (SELECT a FROM hq_saas.x) GROUP BY a", "hq_saas"),
    ).toBeUndefined();
  });
});

describe("aggregate view definitions", () => {
  it("parses a daily state view with its source, groups, states and filter", () => {
    expect(
      parse(
        "SELECT toDate(event_time) AS day, uniqState(user_id) AS users, countState() AS events FROM hq_saas.events WHERE user_id IS NOT NULL AND event_type != 'test' GROUP BY day",
      ),
    ).toEqual({
      source: "events",
      groups: [{ column: "day", sourceColumn: "event_time", bucket: "toDate" }],
      states: [
        { column: "users", fn: "uniq", argument: "user_id" },
        { column: "events", fn: "count" },
      ],
      where: [
        { column: "user_id", operator: "IS NOT NULL" },
        { column: "event_type", operator: "!=", literal: "'test'" },
      ],
    });
  });
  it("accepts a bucket aliased to its own column", () => {
    expect(
      parse("SELECT toDate(at) AS at, uniqState(user_id) AS users FROM events GROUP BY at")?.groups,
    ).toEqual([{ column: "at", sourceColumn: "at", bucket: "toDate" }]);
  });
  it("accepts plain group columns grouped by expression or name", () => {
    expect(
      parse(
        "SELECT tenant_id, toStartOfHour(at) AS hour, sumState(amount) AS total FROM `orders` GROUP BY tenant_id, toStartOfHour(at)",
      )?.groups,
    ).toEqual([
      { column: "tenant_id", sourceColumn: "tenant_id" },
      { column: "hour", sourceColumn: "at", bucket: "toStartOfHour" },
    ]);
  });
  it("reads conditions as ClickHouse stores them, each in parentheses", () => {
    expect(
      parse(
        "SELECT toDate(at) AS day, uniqState(user_id) AS users FROM hq_saas.events WHERE (kind = 'a AND b') AND (user_id IS NOT NULL) AND ((n > 1)) GROUP BY day",
      )?.where,
    ).toEqual([
      { column: "kind", operator: "=", literal: "'a AND b'" },
      { column: "user_id", operator: "IS NOT NULL" },
      { column: "n", operator: ">", literal: "1" },
    ]);
  });
  it("refuses shapes it can't reproduce exactly", () => {
    for (const select of [
      "SELECT toDate(at) AS day, uniqState(user_id) AS users FROM other.events GROUP BY day",
      "SELECT toDate(e.at) AS day, uniqState(u.id) AS users FROM events AS e JOIN users AS u ON e.user_id = u.id GROUP BY day",
      "SELECT toDate(at) AS day, quantileState(0.9)(ms) AS p90 FROM events GROUP BY day",
      "SELECT toDate(at) AS day, uniqState(lower(email)) AS users FROM events GROUP BY day",
      "SELECT toDate(at) AS day, uniqState(user_id) FROM events GROUP BY day",
      "SELECT toDate(at) AS day, country, uniqState(user_id) AS users FROM events GROUP BY day",
      "SELECT toDate(at) AS day, uniqState(user_id) AS users FROM events WHERE lower(kind) = 'x' GROUP BY day",
      "SELECT toDate(at) AS day, uniqState(user_id) AS users FROM (SELECT * FROM events) GROUP BY day",
      "SELECT toDate(at) AS day, avgState(ms) AS ms FROM events GROUP BY day",
      "SELECT toDate(at) AS day FROM events GROUP BY day",
      // An alias shadows the column of the same name wherever it's read.
      "SELECT toDate(at) AS at, uniqState(at) AS days FROM events GROUP BY at",
      "SELECT toDate(at) AS at, uniqState(user_id) AS users FROM events WHERE at > '2026-01-01' GROUP BY at",
      "SELECT kind AS user_id, uniqState(user_id) AS users FROM events GROUP BY user_id",
      "SELECT toDate(at) AS day, uniqState(user_id) AS users FROM events WHERE (kind = 'a') OR (kind = 'b') GROUP BY day",
    ])
      expect(parse(select), select).toBeUndefined();
  });
});

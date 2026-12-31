import { PgDialect } from "drizzle-orm/pg-core";
import { describe, expect, it } from "vitest";

import { requestLogFilter, type RequestLogFilterOptions } from "./filters";
import { parseRequestLogQuery } from "./query";

const dialect = new PgDialect();
const since = new Date("2026-10-17T11:00:00.000Z");
const now = new Date("2026-10-17T12:00:00.000Z");
const DRAFT = "6f1c2a8e-4b1d-4c3e-9a7f-2d5e8b9c0a1f";

function render(options: Partial<RequestLogFilterOptions> = {}) {
  return dialect.sqlToQuery(requestLogFilter("env-1", { since, now, ...options }));
}

describe("request log filter builder", () => {
  it("always starts from the project and the time window, and ends at the period", () => {
    const { sql, params } = render();
    expect(sql).toContain(
      '("gateway_request_log"."project_id" = $1 and "gateway_request_log"."started_at" >= $2 and "gateway_request_log"."started_at" >= ($3::timestamptz - make_interval(',
    );
    expect(sql).toContain("FROM organization_retention AS retention");
    expect(sql).toContain("WHERE owner.id = $4");
    expect(params).toEqual(["env-1", since.toISOString(), now.toISOString(), "env-1"]);
  });

  it("applies the period even when no window is asked for", () => {
    const { sql, params } = render({ since: undefined });
    expect(sql).toContain('"gateway_request_log"."started_at" >= ($2::timestamptz');
    expect(params).toEqual(["env-1", now.toISOString(), "env-1"]);
  });

  it("keeps Published to rows without a draft", () => {
    const { sql } = render({ target: { kind: "published" } });
    expect(sql).toContain('"gateway_request_log"."draft_id" is null');
  });

  it("matches one draft by ID, still inside the project", () => {
    const { sql, params } = render({ target: { kind: "draft", draftId: DRAFT } });
    expect(sql).toMatch(/^\("gateway_request_log"\."project_id" = \$1 and/);
    expect(sql).toContain('"gateway_request_log"."draft_id" = $3');
    expect(params[2]).toBe(DRAFT);
  });

  it("adds no target condition for all targets", () => {
    expect(render({ target: { kind: "all" } }).sql).not.toContain("draft_id");
  });

  it.each([
    ["mcp", '"gateway_request_log"."transport" = $3', ["mcp"]],
    [
      "api",
      '("gateway_request_log"."transport" = $3 and "gateway_request_log"."actor_kind" = $4)',
      ["rest", "credential"],
    ],
    [
      "app",
      '("gateway_request_log"."transport" = $3 and "gateway_request_log"."actor_kind" <> $4)',
      ["rest", "credential"],
    ],
  ] as const)("maps source %s to transport and actor", (source, fragment, values) => {
    const { sql, params } = render({ source });
    expect(sql).toContain(fragment);
    expect(params.slice(2, -2)).toEqual(values);
  });

  it("combines target, source and the closed filters parsed from the URL", () => {
    const query = parseRequestLogQuery(
      { draft: DRAFT, source: "api", status: "error", cache: "miss", range: "1h" },
      7,
      new Date("2026-10-17T12:00:00.000Z"),
    );
    const { sql, params } = dialect.sqlToQuery(requestLogFilter("env-1", { ...query, now }));
    expect(sql).toContain('"gateway_request_log"."draft_id" = $3');
    expect(sql).toContain('"gateway_request_log"."actor_kind" = $5');
    expect(sql).toContain('"gateway_request_log"."cache_status" = $6');
    expect(sql).toContain('"gateway_request_log"."status" >= $7');
    expect(params).toEqual([
      "env-1",
      since.toISOString(),
      DRAFT,
      "rest",
      "credential",
      "miss",
      400,
      now.toISOString(),
      "env-1",
    ]);
  });
});

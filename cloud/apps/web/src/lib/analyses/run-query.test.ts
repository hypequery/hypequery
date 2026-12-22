import { describe, expect, it, vi } from "vitest";
import {
  QUERY_INPUT_SHAPE,
  RUN_QUERY_TOOL,
  coverageOf,
  periodOf,
  queryOutcome,
  runQueryTool,
  type QueryOutcome,
} from "./run-query";

describe("run_query, shared by the embedded and Production chats", () => {
  it("runs a valid query and returns an answer card with the rows for the model", async () => {
    const runQuery = vi.fn(async () => ({
      ok: true as const,
      rows: [{ month: "2026-01", revenue: 5 }],
    }));
    const outcome = await runQueryTool(
      "toolu_1",
      {
        dataset: "orders",
        title: "Revenue by month",
        query: { measures: ["revenue"], by: "month" },
        chart: { type: "bar" },
      },
      runQuery,
    );
    expect(runQuery).toHaveBeenCalledWith("orders", { measures: ["revenue"], by: "month" });
    expect(outcome.isError).toBe(false);
    expect(outcome.answer).toMatchObject({
      answerId: "toolu_1",
      title: "Revenue by month",
      dataset: "orders",
      rowCount: 1,
      chart: { type: "bar" },
    });
    expect(JSON.parse(outcome.content)).toEqual({
      rowCount: 1,
      rows: [{ month: "2026-01", revenue: 5 }],
    });
  });

  it("says where the data ends for a query over a date range", async () => {
    const runQuery = vi.fn(async () => ({ ok: true as const, rows: [{ comments: 35 }] }));
    const latestOf = vi.fn(async () => "2026-10-01 08:00:00");
    const outcome = await runQueryTool(
      "toolu_1",
      {
        dataset: "comments",
        title: "Comments last month",
        query: {
          measures: ["comments"],
          filters: [
            {
              kind: "comparison",
              operator: "inDateRange",
              left: { kind: "reference", name: "submitted_at" },
              right: { kind: "literal", value: "last month" },
            },
          ],
        },
      },
      runQuery,
      () => ({
        timeDimensions: new Set(["submitted_at"]),
        formats: {},
        labels: {},
        additive: new Set(["comments"]),
      }),
      undefined,
      undefined,
      latestOf,
    );
    expect(latestOf).toHaveBeenCalledWith("comments", "submitted_at");
    expect(JSON.parse(outcome.content)).toMatchObject({
      rowCount: 1,
      dataThrough: { field: "submitted_at", latest: "2026-10-01 08:00:00" },
    });
  });

  it("reads no latest date for a query without a date range, and survives a failed read", async () => {
    const runQuery = vi.fn(async () => ({ ok: true as const, rows: [{ comments: 35 }] }));
    const latestOf = vi.fn(async () => {
      throw new Error("down");
    });
    const shape = () => ({
      timeDimensions: new Set(["submitted_at"]),
      formats: {},
      labels: {},
      additive: new Set<string>(),
    });
    const plain = await runQueryTool(
      "toolu_1",
      { dataset: "comments", title: "Comments", query: { measures: ["comments"] } },
      runQuery,
      shape,
      undefined,
      undefined,
      latestOf,
    );
    expect(latestOf).not.toHaveBeenCalled();
    expect(JSON.parse(plain.content).dataThrough).toBeUndefined();
    const dated = await runQueryTool(
      "toolu_2",
      {
        dataset: "comments",
        title: "Comments",
        query: {
          measures: ["comments"],
          filters: [
            {
              kind: "comparison",
              operator: "inDateRange",
              left: { kind: "reference", name: "submitted_at" },
              right: { kind: "literal", value: "last month" },
            },
          ],
        },
      },
      runQuery,
      shape,
      undefined,
      undefined,
      latestOf,
    );
    expect(dated.isError).toBe(false);
    expect(JSON.parse(dated.content).dataThrough).toBeUndefined();
  });

  it("explains a per-query limit as one query's, never the session's", async () => {
    const runQuery = vi.fn(async () => ({
      ok: false as const,
      status: 413,
      message: "The query exceeded its budget.",
      category: "budget-exceeded" as const,
      code: "HQ_SEMANTIC_BUDGET_EXCEEDED",
      retryable: false,
    }));
    const outcome = await runQueryTool(
      "toolu_1",
      { dataset: "responses", title: "Average score", query: { measures: ["avg_score"] } },
      runQuery,
    );
    const body = JSON.parse(outcome.content);
    expect(body.category).toBe("budget-exceeded");
    expect(body.meaning).toMatch(/isn't a limit on this chat or session/);
  });

  it("refuses invalid input without running anything", async () => {
    const runQuery = vi.fn();
    const outcome = await runQueryTool("toolu_1", { dataset: "orders" }, runQuery);
    expect(outcome).toMatchObject({ answer: null, isError: true });
    expect(runQuery).not.toHaveBeenCalled();
  });

  it("returns inspect rows to the model without creating an answer card", async () => {
    const runQuery = vi.fn(async () => ({
      ok: true as const,
      rows: [{ country: "ES", users: 30 }],
    }));
    const outcome = await runQueryTool(
      "toolu_probe",
      {
        dataset: "events",
        title: "Inspect active countries",
        display: "inspect",
        query: { dimensions: ["country"], measures: ["users"], limit: 10 },
      },
      runQuery,
    );
    expect(outcome.answer).toBeNull();
    expect(outcome.isError).toBe(false);
    expect(JSON.parse(outcome.content).rows).toEqual([{ country: "ES", users: 30 }]);
    expect(runQuery).toHaveBeenCalledTimes(1);
  });

  it("tells the model how to fix a compare that leaves out a dimension", async () => {
    const runQuery = vi.fn();
    const outcome = await runQueryTool(
      "toolu_1",
      {
        dataset: "orders",
        title: "Revenue by plan",
        query: {
          dimensions: ["plan", "country"],
          measures: ["revenue"],
          by: "month",
          transforms: [
            {
              op: "compare",
              periodField: "period",
              current: "2026-02-01",
              previous: "2026-01-01",
              measures: ["revenue"],
              groupBy: ["plan"],
            },
          ],
        },
      },
      runQuery,
    );
    expect(outcome).toMatchObject({ answer: null, isError: true });
    expect(outcome.content).toContain("query.transforms:");
    expect(outcome.content).toContain("Add it to the compare's groupBy");
    expect(runQuery).not.toHaveBeenCalled();
  });

  it("tells the model a timezone isn't one before running the query", async () => {
    const runQuery = vi.fn();
    const outcome = await runQueryTool(
      "toolu_1",
      {
        dataset: "orders",
        title: "Revenue by month",
        query: { measures: ["revenue"], by: "month", timezone: "Madrid" },
      },
      runQuery,
    );
    expect(outcome).toMatchObject({ answer: null, isError: true });
    expect(outcome.content).toContain(
      'query.timezone: Use an IANA timezone name, e.g. "Europe/Madrid"; omit it for UTC.',
    );
    expect(runQuery).not.toHaveBeenCalled();
  });

  it("passes having and timezone through chat queries", async () => {
    const runQuery = vi.fn(async () => ({
      ok: true as const,
      rows: [{ country: "ES", users: 42 }],
    }));
    const query = {
      dimensions: ["country"],
      measures: ["users"],
      having: [{ measure: "users", operator: "gte" as const, value: 20 }],
      timezone: "Europe/Madrid",
    };
    const outcome = await runQueryTool(
      "toolu_having",
      { dataset: "events", title: "Active countries", query },
      runQuery,
    );
    expect(outcome.isError).toBe(false);
    expect(runQuery).toHaveBeenCalledWith("events", query);
    expect(outcome.answer?.query).toEqual(query);
  });

  it("applies transforms for the model and card but never sends them to the executor", async () => {
    const runQuery = vi.fn(async () => ({
      ok: true as const,
      rows: [{ events: 90, users: 30 }],
    }));
    const query = {
      measures: ["events", "users"],
      transforms: [
        {
          op: "derive" as const,
          name: "events_per_user",
          operator: "divide" as const,
          left: "events",
          right: "users",
        },
      ],
    };
    // A contract 2 release has no formula calculation, so chat derives it from the result.
    const outcome = await runQueryTool(
      "toolu_transform",
      { dataset: "events", title: "Events per user", query },
      runQuery,
      undefined,
      { extension: 1, calculations: false },
    );
    expect(runQuery).toHaveBeenCalledWith("events", {
      measures: ["events", "users"],
      limit: 10_000,
    });
    expect(outcome.answer?.query).toEqual(query);
    expect(outcome.answer?.chart).toMatchObject({ type: "kpi", y: ["events_per_user"] });
    expect(JSON.parse(outcome.content).rows).toEqual([
      { events: 90, users: 30, events_per_user: 3 },
    ]);
  });

  it("refuses a derive transform where the release runs calculations, naming the formula", async () => {
    const runQuery = vi.fn();
    const outcome = await runQueryTool(
      "toolu_derive",
      {
        dataset: "events",
        title: "Events per user",
        query: {
          measures: ["events", "users"],
          transforms: [
            { op: "derive", name: "per_user", operator: "divide", left: "events", right: "users" },
          ],
        },
      },
      runQuery,
    );
    expect(outcome.isError).toBe(true);
    expect(outcome.content).toContain(
      '{"name":"per_user","formula":{"op":"divide","args":["events","users"]}}',
    );
    expect(runQuery).not.toHaveBeenCalled();
  });

  it("offers the model only the grains the gateway runs (day to year)", () => {
    expect(QUERY_INPUT_SHAPE.properties.by.enum).toEqual([
      "day",
      "week",
      "month",
      "quarter",
      "year",
    ]);
    expect(RUN_QUERY_TOOL.description).not.toMatch(/minute|hour/);
  });

  it("refuses chart.compare when the query has no calculation for it, and says what to add (AN-V1)", async () => {
    const runQuery = vi.fn();
    const outcome = await runQueryTool(
      "toolu_1",
      {
        dataset: "events",
        title: "Monthly active users vs last year",
        query: { measures: ["active_users"], by: "month" },
        chart: { type: "line", compare: "previous-year" },
      },
      runQuery,
    );
    expect(outcome).toMatchObject({ answer: null, isError: true });
    expect(outcome.content).toContain(
      'chart.compare "previous-year" needs a calculation for it in the query',
    );
    expect(outcome.content).toContain(
      '{"name":"cmp","compare":{"to":"previousYear","measures":["active_users"]}}',
    );
    expect(runQuery).not.toHaveBeenCalled();
  });

  it("draws chart.compare from the query's calculation: each measure beside its previous period", async () => {
    const rows = [{ period: "2026-10-01", active_users: 10, active_users_previous: 8 }];
    const outcome = await runQueryTool(
      "toolu_1",
      {
        dataset: "events",
        title: "MAU vs last month",
        query: {
          measures: ["active_users"],
          by: "month",
          calculations: [
            { name: "mom", compare: { to: "previousPeriod", measures: ["active_users"] } },
          ],
        },
        chart: { type: "line", compare: "previous-period" },
      },
      async () => ({ ok: true, rows }),
    );
    expect(outcome.isError).toBe(false);
    expect(outcome.answer?.chart).toMatchObject({
      type: "line",
      compare: "previous-period",
      y: ["active_users", "active_users_previous"],
      previous: { active_users_previous: { of: "active_users", period: "previous month" } },
    });
  });

  // B1 (smoke test of #504): a chat answer named its y and lost the compare's earlier period.
  it("draws a compare's previous period beside a measure the chart names, bars and % change too", async () => {
    const outcome = await runQueryTool(
      "toolu_1",
      {
        dataset: "events",
        title: "MAU by month with MoM %",
        query: {
          measures: ["active_users"],
          by: "month",
          calculations: [
            { name: "mom", compare: { to: "previousPeriod", measures: ["active_users"] } },
          ],
        },
        chart: { type: "bar", y: ["active_users", "active_users_change_pct"] },
      },
      async () => ({ ok: true, rows: [] }),
    );
    expect(outcome.answer?.chart).toMatchObject({
      type: "bar",
      y: ["active_users", "active_users_previous", "active_users_change_pct"],
      previous: { active_users_previous: { of: "active_users", period: "previous month" } },
    });
  });

  it("draws a compare's year-earlier line beside a line chart's measure, compare asked or not", async () => {
    const query = {
      measures: ["active_users"],
      by: "week",
      calculations: [{ name: "yoy", compare: { to: "previousYear", measures: ["active_users"] } }],
    };
    for (const chart of [
      { type: "line", y: ["active_users"] },
      { type: "line", y: ["active_users"], compare: "previous-year" },
    ]) {
      const outcome = await runQueryTool(
        "toolu_1",
        { dataset: "events", title: "WAU vs previous year", query, chart },
        async () => ({ ok: true, rows: [] }),
      );
      expect(outcome.answer?.chart).toMatchObject({
        type: "line",
        y: ["active_users", "active_users_previous"],
        previous: { active_users_previous: { of: "active_users", period: "previous year" } },
      });
    }
  });

  it("takes a shift of a year as the previous year, and charts any value column", async () => {
    const outcome = await runQueryTool(
      "toolu_1",
      {
        dataset: "events",
        title: "MAU and a year ago",
        query: {
          measures: ["active_users", "events"],
          by: "month",
          calculations: [
            {
              name: "users_last_year",
              shift: { measure: "active_users", amount: 12, unit: "month" },
            },
          ],
        },
        chart: {
          y: ["active_users", "users_last_year"],
          layout: "overlay",
          compare: "previous-year",
        },
      },
      async () => ({ ok: true, rows: [] }),
    );
    expect(outcome.answer?.chart).toMatchObject({
      layout: "overlay",
      y: ["active_users", "users_last_year"],
      previous: { users_last_year: { of: "active_users", period: "previous year" } },
    });
  });

  it("refuses a chart naming columns the result doesn't have", async () => {
    const outcome = await runQueryTool(
      "toolu_1",
      {
        dataset: "events",
        title: "MAU",
        query: { measures: ["active_users"], by: "month" },
        chart: { y: ["active_users_mom_pct"], referenceLines: [{ field: "x", aggregate: "avg" }] },
      },
      vi.fn(),
    );
    expect(outcome.isError).toBe(true);
    expect(outcome.content).toContain('"active_users_mom_pct", "x"');
    expect(outcome.content).toContain("Its value columns: active_users.");
  });

  it("returns a failed query to the model and shows no card", async () => {
    const outcome = await runQueryTool(
      "toolu_1",
      { dataset: "orders", title: "Revenue", query: { measures: ["revenue"] } },
      async () => ({ ok: false, status: 400, message: "Unknown measure <b>x</b>" }),
    );
    expect(outcome.answer).toBeNull();
    expect(outcome.isError).toBe(true);
    // Untrusted text is escaped before the model reads it.
    expect(outcome.content).not.toContain("<b>");
  });

  it("reads a gateway response as rows or an error", async () => {
    expect(await queryOutcome(Response.json({ data: [{ a: 1 }] }))).toEqual({
      ok: true,
      rows: [{ a: 1 }],
    });
    expect(
      await queryOutcome(
        Response.json({ error: { message: "Too many requests" } }, { status: 429 }),
      ),
    ).toEqual({ ok: false, status: 429, message: "Too many requests" });
    // A refusal for want of a free slot says so; nothing else does.
    expect(
      await queryOutcome(
        Response.json(
          { error: { code: "HQ_CLOUD_GATEWAY_RATE_LIMITED", message: "Busy.", busy: true } },
          { status: 429 },
        ),
      ),
    ).toEqual({
      ok: false,
      status: 429,
      message: "Busy.",
      code: "HQ_CLOUD_GATEWAY_RATE_LIMITED",
      busy: true,
    });
  });

  it("says which limit a budget-exceeded query hit, and that a time or memory limit can pass on retry", async () => {
    const budget = (code: string) =>
      queryOutcome(
        Response.json(
          {
            error: {
              message: "The invocation budget was exceeded.",
              details: { category: "budget-exceeded", code, retryable: false },
            },
          },
          { status: 413 },
        ),
      );
    const slow = await budget("HQ_EXEC_QUERY_TIME_LIMIT");
    expect(slow).toMatchObject({
      ok: false,
      status: 413,
      category: "budget-exceeded",
      code: "HQ_EXEC_QUERY_TIME_LIMIT",
      retryable: true,
    });
    expect(!slow.ok && slow.message).toMatch(/longer than the 25-second limit.*coarser time grain/);
    const memory = await budget("HQ_EXEC_QUERY_MEMORY_LIMIT");
    expect(!memory.ok && memory.message).toMatch(/more memory/);
    expect(!memory.ok && memory.retryable).toBe(true);
    const large = await budget("HQ_SEMANTIC_BUDGET_EXCEEDED");
    expect(!large.ok && large.message).toMatch(/too large: over 20,000 rows or 64 MB/);
    expect(!large.ok && large.retryable).toBe(false);
    const other = await budget("HQ_SOMETHING_NEW");
    expect(!other.ok && other.message).toMatch(/went over a resource limit/);
    // Never the generic line.
    for (const outcome of [slow, memory, large, other])
      expect(!outcome.ok && outcome.message).not.toContain("invocation budget");
  });

  it("retains structured semantic failure details and classifies availability by category", async () => {
    const requestId = "3f1d9c2e-5b4a-4c8d-9e7f-1a2b3c4d5e6f";
    const invalid = await queryOutcome(
      Response.json(
        {
          error: {
            message: "The semantic query is invalid.",
            details: {
              category: "input-invalid",
              code: "HQ_SEMANTIC_INPUT_INVALID",
              path: "$.operation.filters[0]",
              retryable: false,
              relist: false,
            },
          },
        },
        { status: 400, headers: { "x-hypequery-request-id": requestId } },
      ),
    );
    expect(invalid).toMatchObject({
      ok: false,
      category: "input-invalid",
      code: "HQ_SEMANTIC_INPUT_INVALID",
      path: "$.operation.filters[0]",
      retryable: false,
      requestId,
    });
    const invalidRun = await runQueryTool(
      "toolu_invalid",
      { dataset: "orders", title: "Revenue", query: { measures: ["revenue"] } },
      async () => invalid,
    );
    expect(invalidRun.unavailable).toBeUndefined();
    expect(JSON.parse(invalidRun.content)).toMatchObject({
      category: "input-invalid",
      code: "HQ_SEMANTIC_INPUT_INVALID",
      path: "$.operation.filters[0]",
      requestId,
    });
    // The member's step gets the same category, code and request.
    expect(invalidRun.failure).toEqual({
      category: "input-invalid",
      code: "HQ_SEMANTIC_INPUT_INVALID",
      requestId,
    });

    const unavailable = await runQueryTool(
      "toolu_unavailable",
      { dataset: "orders", title: "Revenue", query: { measures: ["revenue"] } },
      async () => ({
        ok: false,
        status: 503,
        message: "The executor is unavailable.",
        category: "executor-unavailable",
        retryable: true,
      }),
    );
    expect(unavailable.unavailable).toBe(true);

    const invalidOutput = await runQueryTool(
      "toolu_output",
      { dataset: "orders", title: "Revenue", query: { measures: ["revenue"] } },
      async () => ({
        ok: false,
        status: 502,
        message: "The executor returned an invalid result.",
        category: "output-invalid",
      }),
    );
    expect(invalidOutput.unavailable).toBeUndefined();
    expect(invalidOutput.failure).toEqual({ category: "output-invalid" });

    // A failure the gateway said nothing about has nothing for the step.
    const unexplained = await runQueryTool(
      "toolu_unexplained",
      { dataset: "orders", title: "Revenue", query: { measures: ["revenue"] } },
      async () => ({ ok: false, status: 500, message: "The query could not run." }),
    );
    expect(unexplained.isError).toBe(true);
    expect(unexplained.failure).toBeUndefined();
  });

  it("treats the gateway's own uncategorized outages as the service being down", async () => {
    const noRelease = await queryOutcome(
      Response.json(
        {
          error: {
            code: "HQ_CLOUD_GATEWAY_NO_ACTIVE_RELEASE",
            message: "No active release.",
          },
        },
        { status: 503 },
      ),
    );
    expect(noRelease).toMatchObject({
      ok: false,
      status: 503,
      code: "HQ_CLOUD_GATEWAY_NO_ACTIVE_RELEASE",
    });
    expect(noRelease).not.toHaveProperty("category");
    const run = (outcome: QueryOutcome) =>
      runQueryTool(
        "toolu_down",
        { dataset: "orders", title: "Revenue", query: { measures: ["revenue"] } },
        async () => outcome,
      );
    expect((await run(noRelease)).unavailable).toBe(true);
    expect(JSON.parse((await run(noRelease)).content)).toMatchObject({
      code: "HQ_CLOUD_GATEWAY_NO_ACTIVE_RELEASE",
    });
    // A categorized failure is the query's own, whatever its status.
    expect(
      (
        await run({
          ok: false,
          status: 504,
          message: "The query exceeded the execution deadline and was cancelled.",
          category: "cancelled",
        })
      ).unavailable,
    ).toBeUndefined();
    expect((await run({ ok: false, status: 500, message: "Boom" })).unavailable).toBeUndefined();
  });

  it("drops timestamps from a query grouped by period, and charts the measure's format", async () => {
    const shape = {
      timeDimensions: new Set(["pickup_time"]),
      formats: { revenue: { kind: "currency" as const, currency: "USD" } },
    };
    const runQuery = vi.fn(async () => ({
      ok: true as const,
      rows: [{ period: "2026-01-01", revenue: 1 }],
    }));
    const result = await runQueryTool(
      "toolu_1",
      {
        dataset: "trips",
        title: "Revenue by month",
        query: {
          measures: ["revenue"],
          dimensions: ["pickup_time"],
          by: "month",
          orderBy: [{ field: "pickup_time", direction: "asc" }],
        },
      },
      runQuery,
      () => shape,
    );
    expect(runQuery).toHaveBeenCalledWith("trips", {
      measures: ["revenue"],
      dimensions: [],
      by: "month",
      orderBy: [],
    });
    expect(result.content).toContain("pickup_time was left out");
    expect(result.answer?.chart).toEqual({
      type: "line",
      x: "period",
      y: ["revenue"],
      format: { kind: "currency", currency: "USD" },
      formats: { revenue: { kind: "currency", currency: "USD" } },
    });
  });
  it("carries the gateway's request ID from the response onto the answer card", async () => {
    const requestId = "3f1d9c2e-5b4a-4c8d-9e7f-1a2b3c4d5e6f";
    const response = Response.json(
      { data: [{ late: 37 }], meta: { rowCount: 1 } },
      { headers: { "x-hypequery-request-id": requestId } },
    );
    const outcome = await queryOutcome(response);
    expect(outcome).toEqual({ ok: true, rows: [{ late: 37 }], requestId });

    const ran = await runQueryTool(
      "toolu_1",
      { dataset: "shipments", title: "Late shipments", query: { measures: ["late"] } },
      async () => outcome,
    );
    expect(ran.answer).toMatchObject({ answerId: "toolu_1", requestId });
    // The model reads rows, not the ID.
    expect(ran.content).not.toContain(requestId);

    const refused = await queryOutcome(
      Response.json(
        { error: { message: "No." } },
        { status: 400, headers: { "x-hypequery-request-id": requestId } },
      ),
    );
    expect(refused).toMatchObject({ ok: false, requestId });
    // Something that isn't a request ID is dropped, never echoed.
    const forged = await queryOutcome(
      Response.json({ data: [] }, { headers: { "x-hypequery-request-id": "<script>" } }),
    );
    expect(forged).toEqual({ ok: true, rows: [] });
  });
});

describe("where the data ends, for the period asked about", () => {
  const now = new Date("2026-11-25T12:00:00Z");
  const at = (iso: string) => Date.parse(iso);

  it("reads common relative periods in UTC, counting a running one up to now", () => {
    expect(periodOf("last month", now)).toEqual({
      from: at("2026-10-01T00:00:00Z"),
      to: at("2026-11-01T00:00:00Z"),
    });
    expect(periodOf("last quarter", now)).toEqual({
      from: at("2026-07-01T00:00:00Z"),
      to: at("2026-10-01T00:00:00Z"),
    });
    expect(periodOf("this year", now)).toEqual({
      from: at("2026-01-01T00:00:00Z"),
      to: now.getTime(),
    });
    expect(periodOf("last 30 days", now)).toEqual({
      from: at("2026-10-26T12:00:00Z"),
      to: now.getTime(),
    });
    expect(periodOf(["2026-09-01", "2026-09-30"], now)).toEqual({
      from: at("2026-09-01T00:00:00Z"),
      to: at("2026-10-01T00:00:00Z"),
    });
    expect(periodOf("since the reorg", now)).toBeUndefined();
  });

  it("says a period is only partly covered, or not at all, and nothing when it is", () => {
    const lastMonth = periodOf("last month", now);
    expect(coverageOf("2026-10-01 08:00:00", lastMonth)).toMatch(
      /^The data ends at 2026-10-01 08:00 UTC, but this period runs to 2026-11-01 00:00 UTC: it covers only part/,
    );
    expect(coverageOf("2026-10-01 08:00:00", periodOf("last 30 days", now))).toMatch(
      /before this period starts .*holds no rows for this period/,
    );
    expect(coverageOf("2026-10-31 23:10:00", lastMonth)).toBeUndefined();
    expect(coverageOf("2026-10-01 08:00:00", undefined)).toBeUndefined();
  });
});

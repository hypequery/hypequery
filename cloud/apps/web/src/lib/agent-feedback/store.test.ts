import { describe, expect, it, vi } from "vitest";

import type { GatewayLimiterStore } from "@/lib/limits/limiter-store";
import { usageSubjectHash } from "@/lib/usage-metering/subject";
import {
  FEEDBACK_PROJECT_RATE,
  feedbackProjectRateKey,
  feedbackRateKey,
  feedbackRow,
  recordAgentFeedback,
  type FeedbackRow,
} from "./store";

/** The Postgres limiter's cell-rate algorithm, in memory. */
function memoryLimiter(): GatewayLimiterStore & { tat: Map<string, number> } {
  const tat = new Map<string, number>();
  return {
    tat,
    async consumeRate({ key, emissionMs, toleranceMs, now }) {
      const at = now.getTime();
      const current = Math.max(tat.get(key) ?? at, at);
      if (tat.has(key) && current - at > toleranceMs) {
        return { allowed: false, retryAfterMs: current - at - toleranceMs };
      }
      tat.set(key, current + emissionMs);
      return { allowed: true };
    },
    async refundRate({ key, emissionMs }) {
      const current = tat.get(key);
      if (current !== undefined) tat.set(key, current - emissionMs);
    },
    acquireLease: vi.fn(),
    releaseLease: vi.fn(),
    consumeQuota: vi.fn(),
    refundQuota: vi.fn(),
    sweep: vi.fn(),
  };
}

const report = {
  kind: "bug" as const,
  summary: "query_dataset refused with token hqmt_v1_abcdefghijklmnop",
  details: "connected with clickhouse://default:hunter2@ch.example.com:8443",
  attempted: "retried with Bearer abc123def456",
  expected: undefined,
  tool: "query_dataset",
  errorCode: "MCP_INVALID_ARGUMENTS",
};
const now = new Date("2026-11-13T10:00:00Z");

describe("feedbackRow", () => {
  it("strips secrets from every free-text field and the client", () => {
    const row = feedbackRow({
      reporter: { kind: "member", userId: "user-1", organizationId: "org-1", projectId: null },
      surface: "v1",
      report,
      requestId: "req_1",
      userAgent: "hypequery-cli/0.40 token=s3cr3tvalue",
      now,
    });
    const stored = JSON.stringify(row);
    for (const secret of ["hqmt_v1_abcdefghijklmnop", "hunter2", "abc123def456", "s3cr3tvalue"]) {
      expect(stored).not.toContain(secret);
    }
    expect(row).toMatchObject({
      organizationId: "org-1",
      projectId: null,
      actorKind: "member",
      actorId: "user-1",
      tenantKey: null,
      subjectHash: null,
      expected: null,
      errorCode: "MCP_INVALID_ARGUMENTS",
      context: null,
    });
  });

  it("keeps only the route-provided technical context", () => {
    const row = feedbackRow({
      reporter: { kind: "member", userId: "user-1", organizationId: "org-1", projectId: "p" },
      surface: "cloud_ui",
      report,
      requestId: "req_1",
      userAgent: "browser/1",
      context: {
        route: "/logs/:id",
        viewport: "small",
        build: "abc123",
        releaseIdentity: "release-2",
      },
      now,
    });
    expect(row.context).toEqual({
      route: "/logs/:id",
      viewport: "small",
      build: "abc123",
      releaseIdentity: "release-2",
    });
    expect(row.surface).toBe("cloud_ui");
  });

  it("strips a secret passed as the error code", () => {
    const row = feedbackRow({
      reporter: { kind: "member", userId: "user-1", organizationId: "org-1", projectId: null },
      surface: "v1",
      report: { ...report, errorCode: "hqmt_v1_abcdefghijklmnop" },
      requestId: "req_1",
      userAgent: null,
      now,
    });
    expect(row.errorCode).toBe("[redacted:hypequery-token]");
  });

  it("keeps a customer only as their project-scoped pseudonym, bound to the credential's tenant", () => {
    const row = feedbackRow({
      reporter: {
        kind: "customer",
        projectId: "project-1",
        tenantKey: "northwind",
        subject: "auth0|ann",
      },
      surface: "project_mcp",
      report,
      requestId: "req_1",
      userAgent: null,
      now,
    });
    expect(row).toMatchObject({
      organizationId: null,
      projectId: "project-1",
      actorKind: "customer",
      actorId: null,
      tenantKey: "northwind",
      subjectHash: usageSubjectHash("project-1", "northwind", "auth0|ann"),
    });
    expect(JSON.stringify(row)).not.toContain("auth0|ann");
  });

  it("gives each reporter its own rate bucket", () => {
    const keys = new Set([
      feedbackRateKey({ kind: "member", userId: "u", projectId: null }),
      feedbackRateKey({ kind: "credential", credentialId: "u", projectId: "p", tenantKey: null }),
      feedbackRateKey({ kind: "customer", projectId: "p", tenantKey: "a", subject: "u" }),
      feedbackRateKey({ kind: "customer", projectId: "p", tenantKey: "b", subject: "u" }),
    ]);
    expect(keys.size).toBe(4);
  });

  it("gives every reporter on a project one shared bucket, or the organisation's without a project", () => {
    expect(
      feedbackProjectRateKey({ kind: "customer", projectId: "p", tenantKey: "a", subject: "u" }),
    ).toBe("feedback:project:p");
    expect(
      feedbackProjectRateKey({
        kind: "credential",
        credentialId: "c",
        projectId: "p",
        tenantKey: null,
      }),
    ).toBe("feedback:project:p");
    expect(
      feedbackProjectRateKey({ kind: "member", userId: "u", organizationId: "o", projectId: null }),
    ).toBe("feedback:organization:o");
    expect(feedbackProjectRateKey({ kind: "member", userId: "u", projectId: null })).toBeNull();
  });
});

describe("recordAgentFeedback", () => {
  const reporter = { kind: "member" as const, userId: "user-1", projectId: null };

  it("admits ten reports an hour per reporter, then refuses with a wait", async () => {
    const limiter = memoryLimiter();
    const rows: FeedbackRow[] = [];
    const insert = async (row: FeedbackRow) => (rows.push(row), true);
    const record = (at: Date, who = reporter) =>
      recordAgentFeedback(
        { reporter: who, surface: "v1", report, requestId: "req", userAgent: null, now: at },
        { limiter, insert },
      );

    for (let index = 0; index < 10; index += 1) {
      expect((await record(now)).ok).toBe(true);
    }
    const refused = await record(now);
    expect(refused).toEqual({ ok: false, reason: "rate-limited", retryAfterSeconds: 360 });
    // Another reporter has its own allowance.
    expect((await record(now, { ...reporter, userId: "user-2" })).ok).toBe(true);
    // Six minutes later one more report is admitted.
    expect((await record(new Date(now.getTime() + 6 * 60 * 1000))).ok).toBe(true);
    expect(rows).toHaveLength(12);
  });

  it("admits a hundred reports an hour per project, however many customers file them", async () => {
    const limiter = memoryLimiter();
    const rows: FeedbackRow[] = [];
    const insert = async (row: FeedbackRow) => (rows.push(row), true);
    // Every report is from a new subject, as a company minting tokens could make them.
    const record = (subject: string, projectId = "project-1") =>
      recordAgentFeedback(
        {
          reporter: { kind: "customer", projectId, tenantKey: "northwind", subject },
          surface: "project_mcp",
          report,
          requestId: "req",
          userAgent: null,
          now,
        },
        { limiter, insert },
      );

    for (let index = 0; index < FEEDBACK_PROJECT_RATE.perHour; index += 1) {
      expect((await record(`subject-${index}`)).ok).toBe(true);
    }
    expect(await record("one-more")).toEqual({
      ok: false,
      reason: "rate-limited",
      retryAfterSeconds: 36,
    });
    expect(rows).toHaveLength(FEEDBACK_PROJECT_RATE.perHour);
    // The refused reporter keeps their own allowance, and another project is unaffected.
    expect(
      limiter.tat.get(
        feedbackRateKey({
          kind: "customer",
          projectId: "project-1",
          tenantKey: "northwind",
          subject: "one-more",
        }),
      ),
    ).toBe(now.getTime());
    expect((await record("one-more", "project-2")).ok).toBe(true);
  });

  it("gives the allowance back when the project is gone", async () => {
    const limiter = memoryLimiter();
    const outcome = await recordAgentFeedback(
      {
        reporter: { kind: "member", userId: "user-1", projectId: "gone" },
        surface: "v1",
        report,
        requestId: "req",
        userAgent: null,
        now,
      },
      { limiter, insert: async () => false },
    );
    expect(outcome).toEqual({ ok: false, reason: "project-not-found" });
    expect(limiter.tat.get("feedback:member:user-1")).toBe(now.getTime());
    expect(limiter.tat.get("feedback:project:gone")).toBe(now.getTime());
  });
});

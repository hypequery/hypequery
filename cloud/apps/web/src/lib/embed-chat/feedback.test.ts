import { describe, expect, it, vi } from "vitest";

// The record lookup, limiter and insert are injected; nothing here touches Postgres.
vi.mock("@/db", () => ({ db: {} }));

import type { StoredTurnRecord } from "@/lib/chat-record/model";
import { projectProtocolTarget } from "@/lib/projects/protocol-target";
import { usageSubjectHash } from "@/lib/usage-metering/subject";
import { fileEndUserFeedback, type EndUserFeedbackDependencies } from "./feedback";
import { handleThreadsRequest } from "./handler";

const REPORTER = { projectId: "proj-1", tenantId: "northwind", subjectHash: "hash-17" };

/** A turn record with one answer, as `readEndUserRecordByAnswer` returns it. */
const record = {
  id: "rec-1",
  context: { question: "What was revenue last month?" },
  events: [
    {
      seq: 1,
      kind: "answer",
      answerId: "toolu_1",
      actorId: null,
      body: { dataset: "orders", title: "Revenue last month", query: { measures: ["revenue"] } },
      at: "2026-11-24T00:00:00.000Z",
    },
  ],
} as unknown as StoredTurnRecord;

function deps(overrides: Partial<EndUserFeedbackDependencies> = {}) {
  const create = vi.fn(async () => ({ number: 7 }));
  const limiter = {
    consumeRate: vi.fn(async () => ({ allowed: true as const })),
    refundRate: vi.fn(async () => undefined),
  };
  return {
    create,
    limiter,
    deps: {
      readRecord: vi.fn(async () => record),
      create,
      limiter: limiter as never,
      now: () => new Date("2026-11-24T10:00:00Z"),
      ...overrides,
    } satisfies EndUserFeedbackDependencies,
  };
}

describe("an end user's Report a problem", () => {
  it("files a numbered, shared flag with the tenant, the answer's title and their redacted words", async () => {
    const { deps: d, create } = deps();
    const result = await fileEndUserFeedback(
      REPORTER,
      {
        answerId: "toolu_1",
        text: "Revenue should exclude refunds. password=correct-horse-battery",
      },
      d,
    );
    expect(result).toEqual({ ok: true, number: 7 });
    expect(d.readRecord).toHaveBeenCalledWith(REPORTER, "toolu_1");
    const filed = (create.mock.calls[0] as unknown[])[0] as Record<string, unknown>;
    expect(filed).toMatchObject({
      projectId: "proj-1",
      recordId: "rec-1",
      answerId: "toolu_1",
      tenantId: "northwind",
      // Sent on purpose with their words: an Inbox item, as a member's report is (0014).
      kind: "flag",
      origin: "feedback",
      shared: true,
      summary: {
        question: "What was revenue last month?",
        title: "Revenue last month",
        dataset: "orders",
        reporter: "end-user",
      },
    });
    expect(filed.text).toContain("Revenue should exclude refunds.");
    expect(filed.text).not.toContain("correct-horse-battery");
  });

  it("refuses an answer that isn't the end user's own, without filing or spending their rate", async () => {
    const { deps: d, create, limiter } = deps({ readRecord: vi.fn(async () => null) });
    expect(await fileEndUserFeedback(REPORTER, { answerId: "toolu_x", text: "Wrong" }, d)).toEqual({
      ok: false,
      reason: "not-found",
    });
    expect(create).not.toHaveBeenCalled();
    expect(limiter.consumeRate).not.toHaveBeenCalled();
  });

  it("is rate-limited per end user", async () => {
    const { deps: d, create, limiter } = deps();
    limiter.consumeRate.mockResolvedValueOnce({ allowed: false, retryAfterMs: 4_200 } as never);
    expect(await fileEndUserFeedback(REPORTER, { answerId: "toolu_1", text: "Wrong" }, d)).toEqual({
      ok: false,
      reason: "rate-limited",
      retryAfterSeconds: 5,
    });
    expect(create).not.toHaveBeenCalled();
    expect((limiter.consumeRate.mock.calls[0] as unknown[])[0]).toMatchObject({
      key: "answer-feedback:end-user:proj-1:hash-17",
    });
  });
});

describe("POST /embed/threads/feedback", () => {
  const authenticate = vi.fn(async () => ({
    ok: true,
    credential: { credentialId: "cred-1", projectId: "proj-1" },
    principal: { subject: "embed:cred-1:user-17", roles: [], scopes: [] },
    subject: "user-17",
    tenantId: "northwind",
    permissionSet: { id: "ps-1", datasets: {} },
    constraints: [],
  }));
  const call = (body: unknown, feedback: EndUserFeedbackDependencies, method = "POST") =>
    handleThreadsRequest(
      new Request("https://acme.hypequery.app/embed/threads/feedback", {
        method,
        ...(method === "POST" ? { body: JSON.stringify(body) } : {}),
      }),
      projectProtocolTarget("acme-analytics"),
      ["feedback"],
      { authenticate: authenticate as never, feedback },
    );

  it("looks the answer up by the token's tenant and pseudonym, never the request's", async () => {
    const { deps: d } = deps();
    const response = await call({ answerId: "toolu_1", text: "Looks too high" }, d);
    expect(response.status).toBe(201);
    expect(d.readRecord).toHaveBeenCalledWith(
      {
        projectId: "proj-1",
        tenantId: "northwind",
        subjectHash: usageSubjectHash("proj-1", "northwind", "user-17"),
      },
      "toolu_1",
    );
  });

  it("answers 404 for someone else's answer, 429 when rate-limited, 400 for an empty report", async () => {
    expect(
      (
        await call(
          { answerId: "toolu_x", text: "Wrong" },
          deps({ readRecord: vi.fn(async () => null) }).deps,
        )
      ).status,
    ).toBe(404);
    const limited = deps();
    limited.limiter.consumeRate.mockResolvedValueOnce({
      allowed: false,
      retryAfterMs: 60_000,
    } as never);
    const refused = await call({ answerId: "toolu_1", text: "Wrong" }, limited.deps);
    expect(refused.status).toBe(429);
    expect(refused.headers.get("retry-after")).toBe("60");
    expect((await call({ answerId: "toolu_1", text: "   " }, deps().deps)).status).toBe(400);
    expect((await call(undefined, deps().deps, "GET")).status).toBe(405);
  });
});

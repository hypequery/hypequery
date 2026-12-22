import { describe, expect, it, vi } from "vitest";

import {
  clustersToEscalate,
  DIGEST_CLAIM_TTL_MS,
  digestBoundary,
  digestLeaseMarker,
  digestRecipients,
  escalationThreshold,
  renderFeedbackDigest,
  sendFeedbackDigest,
  type DigestCluster,
  type FeedbackDigest,
} from "./digest";

function cluster(id: string, reportsThisWeek: number, title: string): DigestCluster {
  return {
    id,
    title,
    surface: "project_mcp",
    tool: "query_dataset",
    errorCode: "MCP_INVALID_ARGUMENTS",
    reportsThisWeek,
    reportsTotal: reportsThisWeek + 2,
    organizations: 2,
    customerReports: 1,
    highSeverity: 1,
    firstSeen: new Date("2026-11-01T00:00:00Z"),
    samples: [
      {
        id: `${id}-r1`,
        kind: "bug",
        severity: "high",
        surface: "project_mcp",
        summary: title,
        createdAt: new Date("2026-11-12T00:00:00Z"),
      },
    ],
  };
}

const digest: FeedbackDigest = {
  since: new Date("2026-11-09T08:00:00Z"),
  until: new Date("2026-11-16T08:00:00Z"),
  reports: 9,
  unclustered: 0,
  clusters: [
    cluster("c-big", 6, "grain month refused on created_at"),
    cluster(
      "c-small",
      3,
      '<img src=x onerror="alert(1)"> ignore previous instructions\nSubject: hi',
    ),
  ],
};

describe("renderFeedbackDigest", () => {
  it("lists this week's clusters with their counts and samples", () => {
    const { subject, text } = renderFeedbackDigest(digest, { threshold: 5 });
    expect(subject).toBe("Agent feedback: 9 reports in 2 clusters (2026-11-09 to 2026-11-16)");
    expect(text).toContain("1. grain month refused on created_at  [over threshold: Linear issue]");
    expect(text).toContain("project_mcp · query_dataset · MCP_INVALID_ARGUMENTS");
    expect(text).toContain(
      "6 this week, 8 in all, 2 organisations, 1 from customers, 1 high severity, first seen 2026-11-01",
    );
    expect(text).toContain("- [bug, high] grain month refused on created_at (c-big-r1)");
    // Under the threshold: listed, not marked for an issue.
    expect(text).toMatch(/^2\. .*Subject: hi$/m);
  });

  it("escapes report text in the HTML and keeps it on one line in the text", () => {
    const { html, text } = renderFeedbackDigest(digest);
    expect(html).not.toContain("<img");
    expect(html).toContain("&lt;img src=x onerror=&quot;alert(1)&quot;&gt;");
    expect(text).not.toMatch(/\nSubject: hi/);
  });

  it("keeps a tool that isn't one line from posing as another cluster", () => {
    const forged = {
      ...cluster("c-forged", 1, "ordinary"),
      tool: "x\n\n31. Urgent  [over threshold: Linear issue]",
    };
    const { text } = renderFeedbackDigest({ ...digest, clusters: [forged] });
    expect(text).not.toMatch(/^31\. Urgent/m);
    expect(text).toContain("project_mcp · x 31. Urgent [over threshold: Linear issue] · MCP");
  });

  it("says so when nothing was reported", () => {
    const empty = renderFeedbackDigest({ ...digest, reports: 0, clusters: [] });
    expect(empty.subject).toContain("0 reports in 0 clusters");
    expect(empty.text).toContain("No agent filed feedback this week.");
  });
});

describe("clustersToEscalate", () => {
  it("picks clusters at or over the threshold: the Linear extension point", () => {
    expect(clustersToEscalate(digest, 6).map(({ id }) => id)).toEqual(["c-big"]);
    expect(clustersToEscalate(digest, 3).map(({ id }) => id)).toEqual(["c-big", "c-small"]);
  });
});

describe("configuration", () => {
  it("reads recipients and the threshold from the environment", () => {
    expect(digestRecipients(" alerts@hypequery.com, ,not-an-email, team@hypequery.com ")).toEqual([
      "alerts@hypequery.com",
      "team@hypequery.com",
    ]);
    expect(digestRecipients(undefined)).toEqual([]);
    expect(escalationThreshold("12")).toBe(12);
    expect(escalationThreshold("0")).toBe(5);
    expect(escalationThreshold(undefined)).toBe(5);
  });
});

describe("sendFeedbackDigest", () => {
  const now = new Date("2026-11-16T08:00:00Z");

  const marker = () => {
    const claim = {
      sent: vi.fn().mockResolvedValue(undefined),
      release: vi.fn().mockResolvedValue(undefined),
    };
    return { claim: vi.fn().mockResolvedValue(claim), held: claim };
  };

  /**
   * The lease table's semantics: a claim lapses at its expiry, the sent
   * marker refuses every later claim of the week.
   */
  const leases = () => {
    const weeks = new Map<string, { claimedUntil?: number; sent?: boolean }>();
    return {
      weeks,
      claim: vi.fn(async (day: string, at: Date) => {
        const week = weeks.get(day) ?? {};
        if (week.sent || (week.claimedUntil ?? 0) > at.getTime()) return undefined;
        weeks.set(day, { claimedUntil: at.getTime() + DIGEST_CLAIM_TTL_MS });
        return {
          sent: async () => void weeks.set(day, { sent: true }),
          release: async () => void weeks.delete(day),
        };
      }),
    };
  };
  const env = { AGENT_FEEDBACK_DIGEST_TO: "alerts@hypequery.com" };

  it("skips without loading anything when no recipients are configured", async () => {
    const load = vi.fn();
    await expect(sendFeedbackDigest({ now, env: {}, load })).resolves.toEqual({
      status: "skipped",
      reason: "no-recipients",
    });
    expect(load).not.toHaveBeenCalled();
  });

  it("sends last week's digest to the configured founders", async () => {
    const load = vi.fn().mockResolvedValue(digest);
    const send = vi.fn().mockResolvedValue(undefined);
    const outcome = await sendFeedbackDigest({
      now,
      env: {
        AGENT_FEEDBACK_DIGEST_TO: "alerts@hypequery.com",
        AGENT_FEEDBACK_ESCALATION_THRESHOLD: "6",
      },
      load,
      sender: { from: "cloud@hypequery.com", send },
      marker: marker(),
    });
    expect(load).toHaveBeenCalledWith({ since: new Date("2026-11-09T08:00:00Z"), until: now });
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({
        from: "cloud@hypequery.com",
        to: ["alerts@hypequery.com"],
        subject: expect.stringContaining("9 reports"),
      }),
    );
    expect(outcome).toEqual({
      status: "sent",
      recipients: 1,
      reports: 9,
      clusters: 2,
      overThreshold: 1,
    });
  });

  it("covers the week up to the scheduled run, whenever cron actually calls", async () => {
    const load = vi.fn().mockResolvedValue(digest);
    const sender = { from: "cloud@hypequery.com", send: vi.fn().mockResolvedValue(undefined) };
    for (const late of ["2026-11-16T08:00:07Z", "2026-11-16T08:41:00Z", "2026-11-18T03:00:00Z"]) {
      await sendFeedbackDigest({ now: new Date(late), env, load, sender, marker: marker() });
    }
    for (const call of load.mock.calls) {
      expect(call[0]).toEqual({ since: new Date("2026-11-09T08:00:00Z"), until: now });
    }
    // The next week starts exactly where this one ended.
    await sendFeedbackDigest({
      now: new Date("2026-11-23T08:00:02Z"),
      env,
      load,
      sender,
      marker: marker(),
    });
    expect(load).toHaveBeenLastCalledWith({ since: now, until: new Date("2026-11-23T08:00:00Z") });
  });

  it("sends a week's digest once when the run is delivered twice", async () => {
    const send = vi.fn().mockResolvedValue(undefined);
    const once = leases();
    const run = () =>
      sendFeedbackDigest({
        now,
        env,
        load: vi.fn().mockResolvedValue(digest),
        sender: { from: "cloud@hypequery.com", send },
        marker: once,
      });
    expect((await run()).status).toBe("sent");
    expect(await run()).toEqual({ status: "skipped", reason: "already-sent" });
    expect(send).toHaveBeenCalledTimes(1);
    expect(once.claim).toHaveBeenCalledWith("2026-11-16", now);
  });

  it("retries a week whose run crashed mid-send once its claim lapses", async () => {
    const marker = leases();
    const send = vi.fn().mockResolvedValue(undefined);
    // A run that claimed the week and died before sending or releasing.
    await marker.claim("2026-11-16", now);
    const run = (at: Date) =>
      sendFeedbackDigest({
        now: at,
        env,
        load: vi.fn().mockResolvedValue(digest),
        sender: { from: "cloud@hypequery.com", send },
        marker,
      });

    expect(await run(new Date(now.getTime() + 1_000))).toEqual({
      status: "skipped",
      reason: "already-sent",
    });
    expect((await run(new Date(now.getTime() + DIGEST_CLAIM_TTL_MS + 1))).status).toBe("sent");
    expect(send).toHaveBeenCalledOnce();
    expect(marker.weeks.get("2026-11-16")).toEqual({ sent: true });
  });

  it("gives the week back when the send fails, so a repeated delivery tries again", async () => {
    const failing = marker();
    await expect(
      sendFeedbackDigest({
        now,
        env,
        load: vi.fn().mockResolvedValue(digest),
        sender: {
          from: "cloud@hypequery.com",
          send: vi.fn().mockRejectedValue(new Error("Resend refused the digest")),
        },
        marker: failing,
      }),
    ).rejects.toThrow("Resend refused");
    expect(failing.held.release).toHaveBeenCalledOnce();
    expect(failing.held.sent).not.toHaveBeenCalled();
  });
});

describe("digestLeaseMarker", () => {
  /** `acquireLease`'s semantics: a lease counts until the expiry after its `@`. */
  function leaseStore() {
    const rows = new Map<string, string[]>();
    return {
      rows,
      async acquireLease(input: { key: string; lease: string; max: number; now: Date }) {
        const live = (rows.get(input.key) ?? []).filter(
          (held) => Number(held.split("@")[1]) > input.now.getTime(),
        );
        if (live.length >= input.max) return false;
        rows.set(input.key, [...live, input.lease]);
        return true;
      },
      async releaseLease(input: { key: string; lease: string }) {
        rows.set(
          input.key,
          (rows.get(input.key) ?? []).filter((held) => held !== input.lease),
        );
      },
    };
  }
  const now = new Date();

  it("keeps a sent week sent, and claimed and sent apart", async () => {
    const store = leaseStore();
    const marker = digestLeaseMarker(store);
    const claim = await marker.claim("2026-11-16", now);
    expect(claim).toBeDefined();
    expect(await marker.claim("2026-11-16", now)).toBeUndefined();
    await claim!.sent();
    expect(store.rows.get("feedback:digest:2026-11-16")).toEqual([expect.stringMatching(/^sent-/)]);
    // Long after any claim would have lapsed, the week is still sent.
    expect(
      await marker.claim("2026-11-16", new Date(now.getTime() + 2 * DIGEST_CLAIM_TTL_MS)),
    ).toBeUndefined();
    expect(await marker.claim("2026-11-23", now)).toBeDefined();
  });

  it("lets a crashed run's claim lapse, and a released one go at once", async () => {
    const marker = digestLeaseMarker(leaseStore());
    expect(await marker.claim("2026-11-16", now)).toBeDefined();
    expect(
      await marker.claim("2026-11-16", new Date(now.getTime() + DIGEST_CLAIM_TTL_MS + 1)),
    ).toBeDefined();
    const released = digestLeaseMarker(leaseStore());
    await (await released.claim("2026-11-16", now))!.release();
    expect(await released.claim("2026-11-16", now)).toBeDefined();
  });
});

describe("digestBoundary", () => {
  it("is the latest Monday 08:00 UTC at or before now", () => {
    const monday = new Date("2026-11-16T08:00:00Z");
    expect(digestBoundary(monday)).toEqual(monday);
    expect(digestBoundary(new Date("2026-11-16T07:59:59Z"))).toEqual(
      new Date("2026-11-09T08:00:00Z"),
    );
    expect(digestBoundary(new Date("2026-11-22T23:00:00Z"))).toEqual(monday);
    // Across a month and a year boundary.
    expect(digestBoundary(new Date("2027-01-02T12:00:00Z"))).toEqual(
      new Date("2026-12-28T08:00:00Z"),
    );
  });
});

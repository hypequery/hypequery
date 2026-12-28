import { describe, expect, it } from "vitest";
import { encodeRequestLogCursor } from "./cursor";
import { parseRequestLogQuery, requestLogRanges } from "./query";

const parse = (params: Parameters<typeof parseRequestLogQuery>[0], now?: Date) =>
  parseRequestLogQuery(params, 7, now);

describe("request log query", () => {
  it("parses bounded closed filters and a cursor", () => {
    const now = new Date("2026-09-21T12:00:00.000Z");
    const cursor = encodeRequestLogCursor({
      startedAt: new Date("2026-09-21T11:00:00.000Z"),
      requestId: "request-1",
    });
    expect(
      parse(
        {
          range: "1h",
          status: "error",
          transport: "mcp",
          cache: "not-applicable",
          outcome: "forbidden",
          dataset: " orders ",
          q: " HQ_SEMANTIC_FORBIDDEN ",
          cursor,
        },
        now,
      ),
    ).toMatchObject({
      range: "1h",
      since: new Date("2026-09-21T11:00:00.000Z"),
      status: "error",
      transport: "mcp",
      cacheStatus: "not-applicable",
      outcomeCategory: "forbidden",
      datasetName: "orders",
      search: "HQ_SEMANTIC_FORBIDDEN",
      cursor: { startedAt: new Date("2026-09-21T11:00:00.000Z"), requestId: "request-1" },
    });
  });

  it("drops unsupported values and defaults to 24 hours", () => {
    const query = parse({
      range: "month",
      transport: "grpc",
      outcome: "secret",
      source: "chat",
      target: "staging",
    });
    expect(query).toMatchObject({
      range: "24h",
      status: undefined,
      transport: undefined,
      source: undefined,
      target: { kind: "all" },
      outcomeCategory: undefined,
      cursor: null,
    });
  });

  it("reads the shell's draft selection as the draft target", () => {
    const draft = "6F1C2A8E-4B1D-4C3E-9A7F-2D5E8B9C0A1F";
    expect(parse({ draft, target: "published", source: "mcp" })).toMatchObject({
      target: { kind: "draft", draftId: draft.toLowerCase() },
      source: "mcp",
    });
  });

  it("keeps Published only on request and ignores a malformed draft ID", () => {
    expect(parse({ target: "published" }).target).toEqual({ kind: "published" });
    expect(parse({ draft: "'; drop table", target: "published" }).target).toEqual({
      kind: "published",
    });
    expect(parse({ draft: ["not-a-uuid"] }).target).toEqual({ kind: "all" });
  });

  it("filters by tenant and by an end user's pseudonym, never by a raw subject", () => {
    const hash = "a".repeat(64);
    expect(parse({ tenant: " acme ", user: hash.toUpperCase() })).toMatchObject({
      tenantId: "acme",
      endUserSubjectHash: hash,
    });
    const refused = parse({ tenant: "acme;drop", user: "user@acme.example" });
    expect(refused.tenantId).toBeUndefined();
    expect(refused.endUserSubjectHash).toBeUndefined();
  });

  it("accepts only documented refusal reasons", () => {
    expect(parse({ reason: "refused" }).reason).toBe("refused");
    expect(parse({ reason: "HQ_CLOUD_ACCESS_TENANT_DISABLED" }).reason).toBe(
      "HQ_CLOUD_ACCESS_TENANT_DISABLED",
    );
    expect(parse({ reason: "HQ_CLOUD_TENANT_RATE_LIMITED" }).reason).toBe(
      "HQ_CLOUD_TENANT_RATE_LIMITED",
    );
    expect(parse({ reason: "%' OR 1=1" }).reason).toBeUndefined();
  });

  it("offers the usual ranges, then the whole of what is kept", () => {
    expect(requestLogRanges(1)).toEqual(["1h", "24h"]);
    expect(requestLogRanges(3)).toEqual(["1h", "24h", "3d"]);
    expect(requestLogRanges(7)).toEqual(["1h", "24h", "7d"]);
    expect(requestLogRanges(90)).toEqual(["1h", "24h", "7d", "30d", "90d"]);
    expect(requestLogRanges(365)).toEqual(["1h", "24h", "7d", "30d", "90d", "365d"]);
  });

  it("never looks back past what is kept", () => {
    const now = new Date("2026-09-21T12:00:00.000Z");
    const read = (range: string, kept: number) => {
      const query = parseRequestLogQuery({ range }, kept, now);
      return [query.range, (now.getTime() - query.since.getTime()) / 86_400_000];
    };
    expect(read("7d", 7)).toEqual(["7d", 7]);
    expect(read("30d", 7)).toEqual(["7d", 7]);
    expect(read("30d", 90)).toEqual(["30d", 30]);
    expect(read("365d", 45)).toEqual(["45d", 45]);
    expect(read("7d", 1)).toEqual(["24h", 1]);
    for (const range of ["0d", "-7d", "9999d", "7d;", "7"])
      expect(read(range, 365)).toEqual(["24h", 1]);
  });
});

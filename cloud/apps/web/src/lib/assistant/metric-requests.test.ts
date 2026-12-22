import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The store's own rules, with the database mocked. The queries themselves run
 * against Postgres in src/isolation/metric-requests.isolation.test.ts.
 */

const mocks = vi.hoisted(() => ({
  open: [] as { id: string; request: string }[],
  inserted: [] as unknown[],
  updated: [] as unknown[],
  listed: [] as unknown[],
}));

vi.mock("@/db", () => {
  const chain = (result: () => unknown) => {
    const node: Record<string, unknown> = {};
    for (const step of ["from", "leftJoin", "where", "orderBy", "limit", "set", "values"]) {
      node[step] = vi.fn(() => node);
    }
    node.then = (resolve: (value: unknown) => unknown, reject: (error: unknown) => unknown) =>
      Promise.resolve(result()).then(resolve, reject);
    return node;
  };
  return {
    db: {
      select: vi.fn((fields: Record<string, unknown>) =>
        chain(() => ("authorName" in fields ? mocks.listed : mocks.open)),
      ),
      insert: vi.fn(() => {
        const node = chain(() => []) as Record<string, unknown>;
        node.values = vi.fn((values: unknown) => {
          mocks.inserted.push(values);
          return node;
        });
        node.returning = vi.fn(() => Promise.resolve([{ id: "new-id" }]));
        return node;
      }),
      update: vi.fn(() => {
        const node = chain(() => []) as Record<string, unknown>;
        node.set = vi.fn((values: unknown) => {
          mocks.updated.push(values);
          return node;
        });
        node.returning = vi.fn(() =>
          Promise.resolve(mocks.updated.length ? [{ id: "open-id" }] : []),
        );
        return node;
      }),
    },
    databaseDriver: "node-postgres",
  };
});

import {
  MAX_METRIC_REQUEST_LENGTH,
  MAX_OPEN_METRIC_REQUESTS,
  MetricRequestError,
  listMetricRequests,
  normalizeMetricRequest,
  recordMetricRequest,
  resolveMetricRequest,
} from "./metric-requests";

const asker = { projectId: "project-id", userId: "analyst-id" };

beforeEach(() => {
  mocks.open = [];
  mocks.inserted = [];
  mocks.updated = [];
  mocks.listed = [];
});

describe("metric requests", () => {
  it("trims, collapses whitespace and caps a request", () => {
    expect(normalizeMetricRequest("  Weekly   active\nusers  ")).toBe("Weekly active users");
    expect(normalizeMetricRequest("x".repeat(1500))).toHaveLength(MAX_METRIC_REQUEST_LENGTH);
  });

  it("records a new request with the chat it came from", async () => {
    const recorded = await recordMetricRequest({
      ...asker,
      request: "  Net revenue retention by cohort ",
      threadId: "thread-id",
    });
    expect(recorded).toEqual({ id: "new-id" });
    expect(mocks.inserted).toEqual([
      {
        projectId: "project-id",
        requestedByUserId: "analyst-id",
        request: "Net revenue retention by cohort",
        threadId: "thread-id",
      },
    ]);
  });

  it("returns the open request when the member asks for the same thing again", async () => {
    mocks.open = [{ id: "open-id", request: "Net revenue retention" }];
    expect(await recordMetricRequest({ ...asker, request: "net revenue  retention" })).toEqual({
      id: "open-id",
    });
    expect(mocks.inserted).toEqual([]);
  });

  it("refuses an empty request and one past the member's open limit", async () => {
    await expect(recordMetricRequest({ ...asker, request: "   " })).rejects.toMatchObject({
      reason: "empty",
    });
    mocks.open = Array.from({ length: MAX_OPEN_METRIC_REQUESTS }, (_, i) => ({
      id: `id-${i}`,
      request: `metric ${i}`,
    }));
    const refused = recordMetricRequest({ ...asker, request: "Churn rate" });
    await expect(refused).rejects.toBeInstanceOf(MetricRequestError);
    await expect(refused).rejects.toMatchObject({ reason: "limit" });
    expect(mocks.inserted).toEqual([]);
  });

  it("lists requests for the Inbox with ISO dates", async () => {
    const at = new Date("2026-11-17T09:00:00Z");
    mocks.listed = [
      { id: "a", request: "Churn", authorName: "Ana", createdAt: at, resolvedAt: null },
      { id: "b", request: "LTV", authorName: null, createdAt: at, resolvedAt: at },
    ];
    expect(await listMetricRequests("project-id", "open")).toEqual([
      expect.objectContaining({ id: "a", createdAt: "2026-11-17T09:00:00.000Z", resolvedAt: null }),
      expect.objectContaining({ id: "b", resolvedAt: "2026-11-17T09:00:00.000Z" }),
    ]);
  });

  it("resolves a request with who resolved it and how", async () => {
    expect(
      await resolveMetricRequest({
        projectId: "project-id",
        id: "open-id",
        userId: "builder-id",
        resolution: "dismissed",
      }),
    ).toBe(true);
    expect(mocks.updated).toEqual([
      { resolvedAt: expect.any(Date), resolution: "dismissed", resolvedByUserId: "builder-id" },
    ]);
  });
});

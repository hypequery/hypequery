import { describe, expect, it, vi } from "vitest";

import { clusterAgentFeedback, type ClusterJobStore } from "./jobs";

describe("clusterAgentFeedback", () => {
  it("creates clusters before assigning reports to them, and only open ones are compared", async () => {
    const calls: string[] = [];
    const store: ClusterJobStore = {
      unclustered: vi.fn(async () => [
        {
          id: "r1",
          surface: "v1",
          tool: null,
          errorCode: null,
          summary: "drafts_promote hangs on large projects",
          createdAt: new Date("2026-11-12T00:00:00Z"),
        },
      ]),
      clusters: vi.fn(async () => []),
      createClusters: vi.fn(async () => void calls.push("create")),
      assign: vi.fn(async (assignments) => (calls.push("assign"), assignments.size)),
      expire: vi.fn(async () => (calls.push("expire"), { reports: 2, clusters: 1 })),
    };
    const result = await clusterAgentFeedback({
      now: new Date("2026-11-13T00:00:00Z"),
      store,
      newId: () => "cluster-1",
    });
    expect(result).toEqual({ clustered: 1, created: 1, expired: { reports: 2, clusters: 1 } });
    // Retention runs first, so an expiring report is never clustered.
    expect(calls).toEqual(["expire", "create", "assign"]);
    // 180 days before the run, in batches.
    expect(store.expire).toHaveBeenCalledWith(new Date("2026-05-17T00:00:00Z"), 10_000);
    expect(store.clusters).toHaveBeenCalledWith(["v1|-|-"], new Date("2026-08-15T00:00:00Z"));
    expect(store.assign).toHaveBeenCalledWith(new Map([["r1", "cluster-1"]]));
  });

  it("does nothing when every report is clustered", async () => {
    const store = {
      unclustered: vi.fn(async () => []),
      clusters: vi.fn(),
      createClusters: vi.fn(),
      assign: vi.fn(),
      expire: vi.fn(async () => ({ reports: 0, clusters: 0 })),
    };
    await expect(clusterAgentFeedback({ store })).resolves.toEqual({
      clustered: 0,
      created: 0,
      expired: { reports: 0, clusters: 0 },
    });
    expect(store.expire).toHaveBeenCalledOnce();
    expect(store.clusters).not.toHaveBeenCalled();
  });
});

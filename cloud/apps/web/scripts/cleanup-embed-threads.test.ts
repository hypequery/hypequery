import { describe, expect, it, vi } from "vitest";
import {
  deleteDeletedEmbedThreadBatch,
  deletedEmbedThreadCutoff,
  deleteExpiredThreadBatch,
  embedThreadRetentionCutoff,
  enforceEmbedThreadRetention,
} from "./cleanup-embed-threads.mjs";

describe("embedded chat thread retention", () => {
  it("keeps threads for ninety days after their last activity", () => {
    expect(embedThreadRetentionCutoff(new Date("2026-10-17T00:00:00.000Z"))).toEqual(
      new Date("2026-07-19T00:00:00.000Z"),
    );
  });

  it("deletes in bounded, parameterized, oldest-first batches until none remain", async () => {
    const query = vi
      .fn()
      .mockResolvedValueOnce({ rowCount: 2 })
      .mockResolvedValueOnce({ rowCount: 1 })
      .mockResolvedValueOnce({ rowCount: 4 })
      // A Production chat batch blanks its members' sent feedback first, then deletes.
      .mockResolvedValueOnce({ rowCount: 0 })
      .mockResolvedValueOnce({ rowCount: 1 })
      .mockResolvedValueOnce({ rowCount: 2 })
      .mockResolvedValueOnce({ rowCount: 0 });
    const result = await enforceEmbedThreadRetention(
      { query },
      { now: new Date("2026-10-17T00:00:00.000Z"), batchSize: 2 },
    );
    expect(result).toMatchObject({ threads: 3, usage: 4, assistantThreads: 1, deletedThreads: 2 });
    expect(query.mock.calls[0]![0]).toContain("ORDER BY last_activity_at ASC, id ASC");
    expect(query.mock.calls[0]![1]).toEqual([new Date("2026-07-19T00:00:00.000Z"), 2]);
    expect(query.mock.calls[2]![0]).toContain("DELETE FROM embed_message_usage");
    expect(query.mock.calls[3]![0]).toContain(
      "UPDATE answer_feedback SET text = NULL, trace = NULL",
    );
    expect(query.mock.calls[3]![1]).toEqual([new Date("2026-07-19T00:00:00.000Z"), 2]);
    expect(query.mock.calls[4]![0]).toContain("DELETE FROM assistant_thread AS thread");
    expect(query.mock.calls[4]![1]).toEqual([new Date("2026-07-19T00:00:00.000Z"), 2]);
    // Threads their end user deleted go a day later, whatever their last activity.
    expect(query.mock.calls[5]![0]).toContain("WHERE deleted_at < $1");
    expect(query.mock.calls[5]![1]).toEqual([new Date("2026-10-16T00:00:00.000Z"), 2]);
    expect(query).toHaveBeenCalledTimes(7);
  });

  it("removes a deleted thread's transcript a day after its end user deleted it", async () => {
    expect(deletedEmbedThreadCutoff(new Date("2026-10-17T12:00:00.000Z"))).toEqual(
      new Date("2026-10-16T12:00:00.000Z"),
    );
    await expect(deleteDeletedEmbedThreadBatch({ query: vi.fn() }, new Date(), 0)).rejects.toThrow(
      RangeError,
    );
  });

  it("refuses an unbounded batch or another table", async () => {
    await expect(deleteExpiredThreadBatch({ query: vi.fn() }, new Date(), 0)).rejects.toThrow(
      RangeError,
    );
    await expect(
      deleteExpiredThreadBatch({ query: vi.fn() }, new Date(), 10, "semantic_draft"),
    ).rejects.toThrow(RangeError);
  });
});

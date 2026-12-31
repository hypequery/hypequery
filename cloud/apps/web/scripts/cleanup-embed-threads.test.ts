import { describe, expect, it, vi } from "vitest";
import {
  deleteDeletedEmbedThreadBatch,
  deletedEmbedThreadCutoff,
  deleteExpiredThreadBatch,
  enforceEmbedThreadRetention,
  messageUsageCutoff,
} from "./cleanup-embed-threads.mjs";

const NOW = new Date("2026-10-17T00:00:00.000Z");

describe("embedded chat thread retention", () => {
  it("keeps message counters for ninety days, whatever the chat period", () => {
    expect(messageUsageCutoff(new Date("2026-10-17T00:00:00.000Z"))).toEqual(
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
      .mockResolvedValueOnce({ rows: [{ id: "chat" }] })
      .mockResolvedValueOnce({ rowCount: 1 })
      .mockResolvedValueOnce({ rowCount: 2 })
      .mockResolvedValueOnce({ rowCount: 0 });
    const result = await enforceEmbedThreadRetention({ query }, { now: NOW, batchSize: 2 });
    expect(result).toMatchObject({ threads: 3, usage: 4, assistantThreads: 1, deletedThreads: 2 });
    expect(query.mock.calls[0]![0]).toContain(
      "ORDER BY thread.last_activity_at ASC, thread.id ASC",
    );
    expect(query.mock.calls[0]![0]).toMatch(
      /thread\.last_activity_at < .*CASE WHEN retention\.chat_days BETWEEN 1 AND 730 .* ELSE 90 END/,
    );
    expect(query.mock.calls[0]![1]).toEqual([NOW, 2]);
    expect(query.mock.calls[2]![0]).toContain("DELETE FROM embed_message_usage");
    expect(query.mock.calls[2]![1]).toEqual(["2026-07-19"]);
    expect(query.mock.calls[3]![0]).toContain(
      "UPDATE answer_feedback SET text = NULL, trace = NULL",
    );
    expect(query.mock.calls[3]![1]).toEqual([NOW, 2]);
    expect(query.mock.calls[4]![0]).toContain("DELETE FROM assistant_thread AS thread");
    // Only the chats just blanked.
    expect(query.mock.calls[4]![1]).toEqual([NOW, 2, ["chat"]]);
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

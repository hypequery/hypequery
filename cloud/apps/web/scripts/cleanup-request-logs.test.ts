import { describe, expect, it, vi } from "vitest";
import {
  deleteExpiredRequestLogBatch,
  enforceRequestLogRetention,
  REQUEST_LOG_TABLES,
} from "./cleanup-request-logs.mjs";

describe("request log retention", () => {
  it("uses a bounded, parameterized delete, each project on its organisation's period", async () => {
    const query = vi.fn(async (text: string, values: readonly unknown[]) => {
      void text;
      void values;
      return { rowCount: 3 };
    });
    const now = new Date("2026-09-21T12:00:00.000Z");

    await expect(deleteExpiredRequestLogBatch({ query }, now, 50)).resolves.toBe(3);
    expect(query).toHaveBeenCalledWith(
      expect.stringContaining("LEFT JOIN organization_retention AS retention"),
      [now, 50],
    );
    expect(query.mock.calls[0]![0]).toMatch(
      /started_at < \(\$1::timestamptz - make_interval\(hours => 24 \* \(CASE WHEN retention\.request_log_days BETWEEN 1 AND 365 .* ELSE 7 END\)\)\)/,
    );
    expect(query.mock.calls[0]![0]).toContain("LIMIT $2");
  });

  it("continues full batches and stops after the first partial batch, table by table", async () => {
    const query = vi
      .fn()
      .mockResolvedValueOnce({ rowCount: 2 })
      .mockResolvedValueOnce({ rowCount: 2 })
      .mockResolvedValueOnce({ rowCount: 1 })
      .mockResolvedValueOnce({ rowCount: 2 })
      .mockResolvedValueOnce({ rowCount: 0 });

    await expect(
      enforceRequestLogRetention(
        { query },
        { now: new Date("2026-09-21T12:00:00.000Z"), batchSize: 2 },
      ),
    ).resolves.toEqual({ deleted: 7 });
    expect(query).toHaveBeenCalledTimes(5);
    const tables = query.mock.calls.map(([text]) => String(text).match(/DELETE FROM (\w+)/)?.[1]);
    expect(tables).toEqual([
      "gateway_request_log",
      "gateway_request_log",
      "gateway_request_log",
      "assistant_request_log",
      "assistant_request_log",
    ]);
  });

  it("deletes assistant turns on the same retention, and only from known tables", async () => {
    expect(REQUEST_LOG_TABLES).toEqual(["gateway_request_log", "assistant_request_log"]);
    const query = vi.fn(async () => ({ rowCount: 0 }));
    await expect(
      deleteExpiredRequestLogBatch({ query }, new Date(), 10, "user; drop table user"),
    ).rejects.toThrow(RangeError);
    expect(query).not.toHaveBeenCalled();
  });

  it("rejects batch sizes that could loop forever or create unbounded deletes", async () => {
    const query = vi.fn();
    await expect(deleteExpiredRequestLogBatch({ query }, new Date(), 0)).rejects.toThrow(
      RangeError,
    );
    await expect(deleteExpiredRequestLogBatch({ query }, new Date(), 10_001)).rejects.toThrow(
      RangeError,
    );
    expect(query).not.toHaveBeenCalled();
  });
});

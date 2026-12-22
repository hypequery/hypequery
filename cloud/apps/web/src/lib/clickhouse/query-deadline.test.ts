import { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const { lookup, request } = vi.hoisted(() => ({ lookup: vi.fn(), request: vi.fn() }));
vi.mock("node:dns/promises", () => ({ lookup }));
vi.mock("node:https", () => ({ request }));
import { queryClickHouse } from "./test-connection";
const creds = {
  host: "https://ch.example.com",
  database: "analytics",
  username: "reader",
  password: "secret",
};

beforeEach(() => {
  vi.useFakeTimers();
  lookup.mockReset();
  request.mockReset();
});
afterEach(() => vi.useRealTimers());

describe("absolute query deadlines", () => {
  it("does not resolve or connect after an expired deadline", async () => {
    await expect(
      queryClickHouse(creds, "SELECT 1", {
        maxBytes: 100,
        timeoutMs: 1000,
        deadlineMs: Date.now() - 1,
      }),
    ).rejects.toThrow("time budget");
    expect(lookup).not.toHaveBeenCalled();
    expect(request).not.toHaveBeenCalled();
  });
  it("bounds DNS lookup and never connects after a late result", async () => {
    let resolve!: (value: unknown) => void;
    lookup.mockImplementation(
      () =>
        new Promise((done) => {
          resolve = done;
        }),
    );
    const query = queryClickHouse(creds, "SELECT 1", {
      maxBytes: 100,
      timeoutMs: 1000,
      deadlineMs: Date.now() + 100,
    });
    const rejected = expect(query).rejects.toThrow("time budget");
    await vi.advanceTimersByTimeAsync(100);
    await rejected;
    resolve([{ address: "1.1.1.1", family: 4 }]);
    await vi.advanceTimersByTimeAsync(1);
    expect(request).not.toHaveBeenCalled();
  });
  it("aborts a slow streamed response at the deadline and does not retry another address", async () => {
    lookup.mockResolvedValue([
      { address: "1.1.1.1", family: 4 },
      { address: "8.8.8.8", family: 4 },
    ]);
    const socket = new EventEmitter() as EventEmitter & {
      destroy: ReturnType<typeof vi.fn>;
      end: ReturnType<typeof vi.fn>;
      setTimeout: ReturnType<typeof vi.fn>;
    };
    socket.destroy = vi.fn((error) => {
      socket.emit("error", error);
      socket.emit("close");
    });
    socket.end = vi.fn();
    socket.setTimeout = vi.fn();
    request.mockReturnValue(socket);
    const query = queryClickHouse(creds, "SELECT 1", {
      maxBytes: 100,
      timeoutMs: 1000,
      deadlineMs: Date.now() + 100,
    });
    const rejected = expect(query).rejects.toThrow("time budget");
    await vi.advanceTimersByTimeAsync(100);
    await rejected;
    expect(socket.destroy).toHaveBeenCalledOnce();
    expect(request).toHaveBeenCalledOnce();
  });
});

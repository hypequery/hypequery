import { beforeEach, describe, expect, it, vi } from "vitest";

const read = vi.hoisted(() => vi.fn());
vi.mock("@/db", () => ({
  db: {
    select: () => ({ from: () => ({ where: () => ({ limit: read }) }) }),
  },
}));

import { connectionMaxQuerySeconds, forgetConnectionMaxQuerySeconds } from "./query-time-limit";

describe("the gateway's copy of a connection's maximum query time", () => {
  beforeEach(() => {
    read.mockReset();
    forgetConnectionMaxQuerySeconds("project-1");
  });

  it("reads it once, then serves it from the cache until it is forgotten", async () => {
    read.mockResolvedValue([{ maxQuerySeconds: 120 }]);
    expect(await connectionMaxQuerySeconds("project-1", 0)).toBe(120);
    expect(await connectionMaxQuerySeconds("project-1", 1_000)).toBe(120);
    expect(read).toHaveBeenCalledTimes(1);

    read.mockResolvedValue([{ maxQuerySeconds: null }]);
    forgetConnectionMaxQuerySeconds("project-1");
    expect(await connectionMaxQuerySeconds("project-1", 2_000)).toBeNull();
    // And again once the entry expires.
    read.mockResolvedValue([{ maxQuerySeconds: 300 }]);
    expect(await connectionMaxQuerySeconds("project-1", 40_000)).toBe(300);
  });

  it("is the default for no connection, or a value outside the range", async () => {
    read.mockResolvedValue([]);
    expect(await connectionMaxQuerySeconds("project-1", 0)).toBeNull();
    forgetConnectionMaxQuerySeconds("project-1");
    read.mockResolvedValue([{ maxQuerySeconds: 900 }]);
    expect(await connectionMaxQuerySeconds("project-1", 0)).toBeNull();
  });

  it("waits the longest the app allows when it can't be read", async () => {
    read.mockRejectedValue(new Error("database unavailable"));
    expect(await connectionMaxQuerySeconds("project-1", 0)).toBe(300);
  });
});

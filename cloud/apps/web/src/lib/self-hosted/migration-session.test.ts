import { beforeEach, describe, expect, it, vi } from "vitest";

const connect = vi.hoisted(() => vi.fn());
vi.mock("pg", () => ({
  Client: class {
    connect = connect;
    end = async () => undefined;
    on = () => this;
  },
}));

import { openMigrationSession } from "./migration-session";

const failure = (code: string) => Object.assign(new Error(code), { code });
const open = () => openMigrationSession("postgresql://x/y", { attempts: 3, waitMs: 1 });

describe("connecting to migrate", () => {
  beforeEach(() => {
    connect.mockReset();
  });

  it("waits for a Postgres that is still starting", async () => {
    connect
      .mockRejectedValueOnce(failure("ECONNREFUSED"))
      .mockRejectedValueOnce(failure("57P03"))
      .mockResolvedValueOnce(undefined);
    await open();
    expect(connect).toHaveBeenCalledTimes(3);
  });

  it.each(["28P01", "28000", "3D000"])("reports a refused login at once (%s)", async (code) => {
    connect.mockRejectedValue(failure(code));
    await expect(open()).rejects.toThrow(code);
    expect(connect).toHaveBeenCalledTimes(1);
  });
});
